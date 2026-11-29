import forge from 'node-forge';
import { Buffer } from 'buffer';
import JSONbig from 'json-bigint';
import { resolveHistoryDecimals, formatHistoryAmount } from './historyDecimals';
import { apiCredentials } from './background';
import { addZeros, computeWalletKey, removeZeros } from '../app/utils/utils';
import { WALLET_MIXIN, ZANO_ASSET_ID } from '../constants';
import {
	BurnAssetDataType,
	ionicSwapType,
	ParsedAddress,
	ParsedBalance,
	serviceEntriesType,
	Transaction,
	TransactionRaw,
	WalletAsset,
	WalletRaw,
} from '../types';
// window.Buffer = Buffer;
import { IAsset } from '../types';

interface JWTPayload {
	body_hash: string;
	user: string;
	salt: string;
	exp: number;
}

function createJWSToken(payload: JWTPayload, secretStr: string): string {
	const header = { alg: 'HS256', typ: 'JWT' };
	const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64').replace(/=/g, '');
	const encodedPayload = Buffer.from(JSON.stringify(payload))
		.toString('base64')
		.replace(/=/g, '');

	const signature = forge.hmac.create();
	signature.start('sha256', secretStr);
	signature.update(`${encodedHeader}.${encodedPayload}`);
	const encodedSignature = forge.util.encode64(signature.digest().getBytes()).replace(/=/g, '');

	return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}

function generateRandomString(length: number) {
	const bytes = forge.random.getBytesSync(Math.ceil(length / 2));
	const hexString = forge.util.bytesToHex(bytes);
	return hexString.substring(0, length);
}

function generateAccessToken(httpBody: string) {
	if (!apiCredentials?.token) {
		throw new Error('No API credentials found, extension is not connected');
	}

	// Calculate the SHA-256 hash of the HTTP body
	const md = forge.md.sha256.create();
	md.update(httpBody);
	const bodyHash = md.digest().toHex();

	// Example payload
	const payload = {
		body_hash: bodyHash,
		user: 'zano_extension',
		salt: generateRandomString(64),
		exp: Math.floor(Date.now() / 1000) + 60, // Expires in 1 minute
	};

	return createJWSToken(payload, apiCredentials?.token);
}

interface fetchDataProps {
	offset: number;
	update_provision_info: boolean;
	exclude_mining_txs: boolean;
	count: number;
	order: string;
	exclude_unconfirmed: boolean;
}

export const fetchData = async (
	method: string,
	params: string | fetchDataProps | object = {},
	signal?: AbortSignal,
): Promise<Response> => {
	const httpBody: string = JSON.stringify({
		jsonrpc: '2.0',
		id: '0',
		method,
		params,
	});

	return fetch(`http://localhost:${apiCredentials.port}/json_rpc`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'Zano-Access-Token': generateAccessToken(httpBody),
		},
		body: httpBody,
		signal,
	});
};

const fetchTxData = async () => {
	const response = await fetchData('get_recent_txs_and_info3', {
		offset: 0,
		update_provision_info: true,
		exclude_mining_txs: true,
		count: 20,
		order: 'FROM_END_TO_BEGIN',
		exclude_unconfirmed: false,
	});
	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}
	const data = await response.text();

	return JSONbig.parse(data);
};

// Aliases are display data and rarely change, but the popup polls every second and the
// desktop wallet's RPC server is small. A successful lookup is cached for a minute; after
// that it is refreshed, and the last successful alias is still shown until the refresh
// finishes. A failed lookup resolves to null ("unknown"), replacing any earlier alias, so a
// stale alias is never shown after a failure; it is retried after a few seconds. Concurrent
// callers share one in-flight lookup. Anything that needs an authoritative answer (e.g. the
// CREATE_ALIAS guard) must use getAliasByAddress instead.
const ALIAS_CACHE_TTL_MS = 60_000;
const ALIAS_FAILURE_RETRY_MS = 5_000;
const ALIAS_LOOKUP_TIMEOUT_MS = 15_000;
const ACTIVE_ALIAS_WAIT_MS = 2_000;
const LIST_ALIAS_WAIT_MS = 500;
const ALIAS_STALE_LIMIT_MS = 15_000;
const aliasCache = new Map<string, { alias: string | null; expiresAt: number }>();
const aliasLookups = new Map<string, { lookup: Promise<string | null>; startedAt: number }>();

const lookupAlias = async (address: string): Promise<string | null> => {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), ALIAS_LOOKUP_TIMEOUT_MS);

	try {
		const response = await fetchData('get_alias_by_address', address, controller.signal);

		if (!response.ok) {
			throw new Error(`HTTP error! status: ${response.status}`);
		}

		const data = await response.json();
		const status = data?.result?.status;
		let alias = '';

		if (status === 'OK') {
			const firstAlias = data.result.alias_info_list?.[0]?.alias;

			if (typeof firstAlias !== 'string' || !firstAlias) {
				throw new Error('Malformed alias lookup response');
			}

			alias = firstAlias;
		} else if (status !== 'NOT_FOUND') {
			throw new Error(`Unexpected alias lookup status: ${status ?? 'none'}`);
		}

		aliasCache.set(address, { alias, expiresAt: Date.now() + ALIAS_CACHE_TTL_MS });
		return alias;
	} catch (error) {
		console.warn('Alias lookup failed:', error);
		aliasCache.set(address, { alias: null, expiresAt: Date.now() + ALIAS_FAILURE_RETRY_MS });
		return null;
	} finally {
		clearTimeout(timeout);
	}
};

const isFresh = (address: string): boolean => {
	const cached = aliasCache.get(address);
	return !!cached && cached.expiresAt > Date.now();
};

// The alias to show without a lookup: alias, '' (none) or null (unknown). An expired entry is
// still shown while its refresh is pending (every reader starts or queues one), but never more
// than ALIAS_STALE_LIMIT_MS past expiry, however long the refresh takes to start.
const peekAlias = (address: string): string | null => {
	const cached = aliasCache.get(address);

	if (!cached || cached.expiresAt + ALIAS_STALE_LIMIT_MS <= Date.now()) {
		return null;
	}

	return cached.alias;
};

// Starts the lookup for an address, or joins the one in flight. Never rejects.
const requestAlias = (address: string): { lookup: Promise<string | null>; startedAt: number } => {
	const pending = aliasLookups.get(address);

	if (pending) {
		return pending;
	}

	const entry = {
		lookup: lookupAlias(address).finally(() => aliasLookups.delete(address)),
		startedAt: Date.now(),
	};
	aliasLookups.set(address, entry);
	return entry;
};

// Resolves to `value`, or to `fallback` after `ms`.
const withinMs = async <T>(value: Promise<T>, ms: number, fallback: T): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), ms);
	});

	try {
		return await Promise.race([value, limit]);
	} finally {
		clearTimeout(timer);
	}
};

// Resolves to the address's alias, '' when it has none, or null when that is unknown. While
// an expired alias may still be shown (see peekAlias), it is returned at once and refreshed.
// Otherwise a lookup is waited for at most ACTIVE_ALIAS_WAIT_MS from when it started, so a
// stuck lookup delays one poll, not every poll. A slower lookup keeps running and is cached.
export const getAlias = async (address: string): Promise<string | null> => {
	if (isFresh(address)) {
		return peekAlias(address);
	}

	const { lookup, startedAt } = requestAlias(address);
	const lastKnown = peekAlias(address);

	if (lastKnown !== null) {
		return lastKnown;
	}

	const remaining = ACTIVE_ALIAS_WAIT_MS - (Date.now() - startedAt);

	return remaining > 0 ? withinMs(lookup, remaining, null) : null;
};

// Aliases for the wallet list are looked up in the background, one at a time and in the
// order they were queued, so the list never waits for them and every wallet gets its turn.
// The queue moves on after ACTIVE_ALIAS_WAIT_MS; a slower lookup keeps running on its own.
const aliasQueue: string[] = [];
let aliasQueueRunning = false;
const aliasQueueIdleListeners = new Set<() => void>();

const runAliasQueue = async (): Promise<void> => {
	try {
		while (aliasQueue.length > 0) {
			const next = aliasQueue.shift() as string;

			if (!isFresh(next) && !aliasLookups.has(next)) {
				await withinMs(requestAlias(next).lookup, ACTIVE_ALIAS_WAIT_MS, null);
			}
		}
	} finally {
		aliasQueueRunning = false;
		aliasQueueIdleListeners.forEach((notify) => notify());
	}
};

// Returns true when the address was added (false when it was already queued).
const queueAliasLookup = (address: string): boolean => {
	const added = !aliasQueue.includes(address);

	if (added) {
		aliasQueue.push(address);
	}

	if (!aliasQueueRunning) {
		aliasQueueRunning = true;
		runAliasQueue();
	}

	return added;
};

// Resolves when the queue is empty, or after `ms`. Leaves nothing attached either way.
const waitForAliasQueue = (ms: number): Promise<void> =>
	new Promise((resolve) => {
		if (!aliasQueueRunning) {
			resolve();
			return;
		}

		let timer: ReturnType<typeof setTimeout> | undefined;
		const done = () => {
			clearTimeout(timer);
			aliasQueueIdleListeners.delete(done);
			resolve();
		};

		timer = setTimeout(done, ms);
		aliasQueueIdleListeners.add(done);
	});

export const getAliasDetails = async (alias: string) => {
	const response = await fetchData('get_alias_details', { alias });
	const data = await response.json();
	if (data.result.status === 'OK') {
		return data.result.alias_details;
	}
	return '';
};

const walletKeyOf = (wallet: WalletRaw): string =>
	computeWalletKey(wallet.wi.address, !!wallet.wi.is_watch_only, !!wallet.wi.is_auditable);

const pickDeterministic = (wallets: WalletRaw[]): WalletRaw => {
	if (wallets.length === 0) {
		throw new Error('No wallets to select from');
	}
	return wallets.reduce((a, b) => (Number(a.wallet_id) <= Number(b.wallet_id) ? a : b));
};

const fetchRawWallets = async (): Promise<WalletRaw[]> => {
	const response = await fetchData('mw_get_wallets');
	const data = await response.json();

	return data?.result?.wallets || [];
};

export const getWallets = async () => {
	const rawWallets = await fetchRawWallets();
	const entries = [];
	let waitForAliases = false;

	// A bad entry is skipped instead of failing the whole list. Missing aliases are queued.
	for (const wallet of rawWallets) {
		try {
			const { address } = wallet.wi;
			const balanceRaw =
				wallet?.wi?.balances?.find((asset) => asset.asset_info.asset_id === ZANO_ASSET_ID)
					?.total || '0';

			entries.push({
				address,
				balance: removeZeros(balanceRaw),
				is_watch_only: !!wallet.wi.is_watch_only,
				is_auditable: !!wallet.wi.is_auditable,
				wallet_id: wallet.wallet_id,
				walletKey: walletKeyOf(wallet),
			});

			// A lookup already in flight is not queued again; its result is cached when it ends.
			if (
				!isFresh(address) &&
				!aliasLookups.has(address) &&
				queueAliasLookup(address) &&
				peekAlias(address) === null
			) {
				waitForAliases = true;
			}
		} catch (error) {
			console.error('Skipping unreadable wallet entry:', error);
		}
	}

	if (rawWallets.length > 0 && entries.length === 0) {
		throw new Error('No readable wallet entries');
	}

	// When this call queues a lookup for an alias with nothing to show yet, give the queue a
	// moment, so a responsive wallet shows aliases on the first poll. Anything slower shows up
	// on a later poll.
	if (waitForAliases) {
		await waitForAliasQueue(LIST_ALIAS_WAIT_MS);
	}

	// Rows whose alias expired during the wait are queued too, without waiting again.
	entries.forEach(({ address }) => {
		if (!isFresh(address) && !aliasLookups.has(address)) {
			queueAliasLookup(address);
		}
	});

	return entries.map(({ address, ...rest }) => ({
		address,
		alias: peekAlias(address) ?? '',
		...rest,
	}));
};

export const getActiveWalletKey = async (): Promise<string | null> => {
	return new Promise((resolve) => {
		chrome.storage.local.get(['walletKey'], (result) => {
			resolve(typeof result?.walletKey === 'string' ? result.walletKey : null);
		});
	});
};

export const setActiveWalletKey = async (walletKey: string): Promise<void> => {
	return new Promise((resolve) => {
		chrome.storage.local.set({ walletKey }, () => resolve());
	});
};

export const resolveActiveWallet = async (): Promise<WalletRaw> => {
	const wallets = await fetchRawWallets();

	if (wallets.length === 0) {
		throw new Error('No wallets available');
	}

	const addressResponse = await fetchData('getaddress');

	if (!addressResponse.ok) {
		throw new Error(`HTTP error! status: ${addressResponse.status}`);
	}

	const addressParsed: ParsedAddress = await addressResponse.json();
	const currentAddress = addressParsed?.result?.address;

	const addressMatches = wallets.filter((wallet) => wallet.wi.address === currentAddress);

	if (addressMatches.length === 0) {
		throw new Error('Active wallet not found among available wallets');
	}

	const storedKey = await getActiveWalletKey();

	const active =
		addressMatches.find((wallet) => walletKeyOf(wallet) === storedKey) ??
		pickDeterministic(addressMatches);

	const activeKey = walletKeyOf(active);

	if (storedKey !== activeKey) {
		await setActiveWalletKey(activeKey);
	}

	return active;
};

export const selectWalletByKey = async (walletKey: string): Promise<void> => {
	const wallets = await fetchRawWallets();
	const matches = wallets.filter((wallet) => walletKeyOf(wallet) === walletKey);

	if (matches.length === 0) {
		throw new Error('Wallet not found');
	}

	const target = pickDeterministic(matches);

	const res = await fetchData('mw_select_wallet', { wallet_id: target.wallet_id });

	if (!res.ok) {
		throw new Error(`HTTP error! status: ${res.status}`);
	}

	const json = await res.json();

	if (json.error) throw new Error(json.error.message || 'Unknown error while selecting wallet');

	await setActiveWalletKey(walletKey);
};

export const getCurrentWalletFlags = async (): Promise<{
	isWatchOnly: boolean;
	isAuditable: boolean;
}> => {
	const current = await resolveActiveWallet();

	return {
		isWatchOnly: !!current.wi?.is_watch_only,
		isAuditable: !!current.wi?.is_auditable,
	};
};

const getMixin = async (): Promise<number> => {
	const { isAuditable } = await getCurrentWalletFlags();
	return isAuditable ? WALLET_MIXIN.AUDITABLE : WALLET_MIXIN.DEFAULT;
};

export const getWalletData = async () => {
	const active = await resolveActiveWallet();
	const isWatchOnly = !!active.wi?.is_watch_only;
	const isAuditable = !!active.wi?.is_auditable;

	const addressResponse = await fetchData('getaddress');
	const addressParsed: ParsedAddress = await addressResponse.json();
	const { address } = addressParsed.result;

	if (address !== active.wi.address) {
		throw new Error(`Wallet mismatch. Expected ${active.wi.address}, got ${address}`);
	}

	const balanceResponse = await fetchData('getbalance');
	const balanceParsed: ParsedBalance = JSONbig.parse(await balanceResponse.text());

	const assets: WalletAsset[] = balanceParsed.result.balances
		.map((asset) => ({
			name: asset.asset_info.full_name,
			ticker: asset.asset_info.ticker,
			assetId: asset.asset_info.asset_id,
			decimalPoint: asset.asset_info.decimal_point,
			balance: removeZeros(asset.total, asset.asset_info.decimal_point),
			unlockedBalance: removeZeros(asset.unlocked, asset.asset_info.decimal_point),
		}))
		.sort((a, b) => {
			if (a.assetId === ZANO_ASSET_ID) return -1;
			if (b.assetId === ZANO_ASSET_ID) return 1;
			return 0;
		});

	const balance = removeZeros(
		balanceParsed.result.balances.find((asset) => asset.asset_info.asset_id === ZANO_ASSET_ID)
			?.total || '0',
	);

	const txDataResponse = await fetchTxData();
	const txData: TransactionRaw[] = txDataResponse.result.transfers;
	const historyDecimals = await resolveHistoryDecimals(
		(txData ?? [])
			.filter((tx) => !tx.is_service)
			.flatMap((tx) =>
				(Array.isArray(tx.subtransfers_by_pid) ? tx.subtransfers_by_pid : []).flatMap(
					(group) => group.subtransfers.map((transfer) => transfer.asset_id),
				),
			),
		new Map(assets.map((asset) => [asset.assetId, asset.decimalPoint])),
		getAssetInfo,
	);

	let transactions: Transaction[] = [];

	if (txData) {
		transactions = txData
			.filter((tx) => !tx.is_service)
			.map((tx) => {
				const subtransfers_by_pid =
					tx.subtransfers_by_pid instanceof Array ? tx.subtransfers_by_pid : [];

				const subtransfersByPidMapped = subtransfers_by_pid.map((group) => ({
					paymentId: group.payment_id,
					subtransfers: group.subtransfers.map((transfer) => ({
						amount: formatHistoryAmount(
							transfer.amount,
							historyDecimals.get(transfer.asset_id),
						),
						assetId: transfer.asset_id,
						incoming: transfer.is_income,
					})),
				}));

				const transfersMapped = subtransfers_by_pid
					.flatMap((group) => group.subtransfers)
					.map((transfer) => ({
						amount: formatHistoryAmount(
							transfer.amount,
							historyDecimals.get(transfer.asset_id),
						),
						assetId: transfer.asset_id,
						incoming: transfer.is_income,
					}));

				return {
					isConfirmed: tx.height !== 0,
					txHash: tx.tx_hash,
					blobSize: tx.tx_blob_size,
					timestamp: tx.timestamp,
					height: tx.height,
					comment: tx.comment,
					fee: removeZeros(tx.fee),
					addresses: tx.remote_addresses,
					isInitiator: !!tx.employed_entries?.spent?.some((e) => e?.index === 0),
					subtransfersByPid: subtransfersByPidMapped,
					transfers: transfersMapped,
					paymentId:
						subtransfers_by_pid.length === 1
							? (subtransfers_by_pid[0]?.payment_id ?? '')
							: '',
				};
			});
	}

	const alias = await getAlias(address);

	return {
		address,
		alias: alias ?? '',
		aliasUnknown: alias === null,
		balance,
		transactions,
		assets,
		isWatchOnly,
		isAuditable,
	};
};

export const ionicSwap = async (swapParams: ionicSwapType) => {
	const response = await fetchData('ionic_swap_generate_proposal', {
		proposal: {
			to_initiator: [
				{
					asset_id: swapParams.destinationAssetID,
					amount: addZeros(
						swapParams.destinationAssetAmount,
						swapParams.destinationAsset.decimal_point,
					),
				},
			],
			to_finalizer: [
				{
					asset_id: swapParams.currentAssetID,
					amount: addZeros(
						swapParams.currentAssetAmount,
						swapParams.currentAsset.decimal_point,
					),
				},
			],
			mixins: await getMixin(),
			fee_paid_by_a: 10000000000,
			expiration_time: swapParams.expirationTimestamp,
		},
		destination_address: swapParams.destinationAddress,
	});

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();
	return data;
};

export const ionicSwapAccept = async (swapParams: { hex_raw_proposal: unknown }) => {
	console.log(swapParams.hex_raw_proposal);

	const response = await fetchData('ionic_swap_accept_proposal', {
		hex_raw_proposal: swapParams.hex_raw_proposal,
	});

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();
	return data;
};

export const createAlias = async ({
	alias,
	address,
	comment,
}: {
	address: string;
	alias: string;
	comment?: string;
}) => {
	const response = await fetchData('register_alias', {
		al: {
			address,
			alias,
			comment,
		},
	});
	const data = await response.json();

	return data;
};

export const updateAlias = async ({
	alias,
	address,
	comment,
}: {
	address: string;
	alias: string;
	comment?: string;
}) => {
	const response = await fetchData('update_alias', {
		al: {
			address,
			alias,
			comment,
		},
	});
	const data = await response.json();

	return data;
};

export const getAliasByAddress = async (address: string) => {
	const response = await fetchData('get_alias_by_address', address);
	const data = await response.json();

	return data?.result;
};

export const transfer = async (
	assetId = ZANO_ASSET_ID,
	destination: string | undefined,
	amount: string | undefined,
	decimalPoint: number,
	comment?: string,
	destinations: { address: string; amount: number }[] = [],
	serviceEntries?: serviceEntriesType[],
	serviceEntriesPermanent?: boolean,
) => {
	const allDestinations =
		destinations.length > 0
			? destinations.map((dest) => ({
					address: dest.address,
					amount: addZeros(
						dest.amount,
						typeof decimalPoint === 'number' ? decimalPoint : 12,
					),
					asset_id: assetId,
				}))
			: [
					{
						address: destination,
						amount: addZeros(
							String(amount),
							typeof decimalPoint === 'number' ? decimalPoint : 12,
						),
						asset_id: assetId,
					},
				];

	const options: {
		destinations: typeof allDestinations;
		fee: number;
		mixin: number;
		comment?: string;
		service_entries?: serviceEntriesType[];
		service_entries_permanent?: boolean;
	} = {
		destinations: allDestinations,
		fee: 10000000000,
		mixin: await getMixin(),
	};

	if (comment) options.comment = comment;

	if (serviceEntries && serviceEntries.length > 0) {
		options.service_entries = serviceEntries;
	}

	if (typeof serviceEntriesPermanent === 'boolean') {
		options.service_entries_permanent = serviceEntriesPermanent;
	}

	const response = await fetchData('transfer', options);

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	return response.json();
};

// TODO: move bridge address to the config
export const burnBridge = async (
	amount: string,
	destinationAddress: string,
	destinationChainId: string,
	assetId = ZANO_ASSET_ID,
) => {
	const bodyData = {
		service_id: 'B',
		instruction: 'BI',
		dst_add: destinationAddress,
		dst_net_id: destinationChainId,
		uniform_padding: '    ',
	};

	const jsonString = JSON.stringify(bodyData);
	const bytes = new TextEncoder().encode(jsonString);
	const bodyHex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

	const response = await fetchData('burn_asset', {
		fee: 10000000000,
		mixin: await getMixin(),
		service_entries_permanent: true,
		asset_id: assetId,
		burn_amount: addZeros(amount),
		service_entries: [
			{
				service_id: 'X',
				instruction: '',
				security: '',
				body: bodyHex,
				flags: 5,
			},
		],
		point_tx_to_address:
			'ZxCzikmFWMZEX8z3nojPyzcFUeEYcihX2jFvhLLYvJqtdgne2RLFd6UDaPgmzMNgDZP71E7citLPei4pLCWDjUWS1qGzMuagu',
		native_amount: 10000000000,
	});

	// console.log(response);

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();
	return data;
};

export const signMessage = async (message: string) => {
	const base64 = Buffer.from(message).toString('base64');

	const signRequest = {
		buff: base64,
	};

	const response = await fetchData('sign_message', signRequest);

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();
	return data;
};
export const createConnectKey = async () =>
	fetch(`http://localhost:${apiCredentials.port}/connect-api-consumer`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
		},
	}).then((r) => r.json());

export const validateConnectKey = async (key: string | undefined) =>
	fetch(`http://localhost:${apiCredentials.port}/validate-connection-key`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({ key }),
	}).then((r) => r.json());

export const getSwapProposalInfo = async (hex: string | undefined) => {
	const response = await fetchData('ionic_swap_get_proposal_info', {
		hex_raw_proposal: hex,
	});

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();

	return data;
};

export async function getWhiteList() {
	const fetchedWhiteList = await fetch('https://api.zano.org/assets_whitelist.json')
		.then((response) => response.json())
		.then((data) => data.assets);

	if (fetchedWhiteList.every((e: { asset_id: string }) => e.asset_id !== ZANO_ASSET_ID)) {
		fetchedWhiteList.push({
			asset_id: ZANO_ASSET_ID,
			ticker: 'ZANO',
			full_name: 'Zano',
			decimal_point: 12,
		});
	}

	return fetchedWhiteList;
}

export async function getAssetInfo(assetId: string) {
	const response = await fetchData('get_asset_info', { asset_id: assetId });

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();

	return data;
}

export async function getAsset(assetId: string): Promise<IAsset | undefined> {
	if (assetId === ZANO_ASSET_ID) {
		return {
			asset_id: ZANO_ASSET_ID,
			ticker: 'ZANO',
			full_name: 'Zano',
			decimal_point: 12,
		};
	}
	const assetRsp = await getAssetInfo(assetId);
	const asset = assetRsp?.result?.asset_descriptor;

	if (!asset) {
		return undefined;
	}

	return { ...asset, asset_id: assetId };
}

export async function addAssetToWhitelist(assetId: string) {
	const response = await fetchData('assets_whitelist_add', {
		asset_id: assetId,
	});
	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}
	const data = await response.json();
	return data;
}

export const burnAsset = async ({
	assetId,
	burnAmount,
	nativeAmount = '0',
	pointTxToAddress,
	serviceEntries = [],
}: BurnAssetDataType) => {
	const asset_data = await getAsset(assetId);

	if (!asset_data) {
		throw new Error('Unable to fetch asset data');
	}

	const response = await fetchData('burn_asset', {
		fee: 10000000000,
		mixin: await getMixin(),
		service_entries_permanent: true,
		asset_id: assetId,
		burn_amount: addZeros(burnAmount, asset_data?.decimal_point),
		service_entries: serviceEntries || [],
		point_tx_to_address: typeof pointTxToAddress === 'string' ? pointTxToAddress : undefined,
		native_amount: parseInt(addZeros(nativeAmount, 12).toFixed(0)),
	});

	if (!response.ok) {
		throw new Error(`HTTP error! status: ${response.status}`);
	}

	const data = await response.json();
	return data;
};
