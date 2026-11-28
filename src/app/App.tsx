/* global chrome */
import React from 'react';
import { useContext, useEffect, useState } from 'react';
import { Router, goTo } from 'react-chrome-extension-router';
import Big from 'big.js';
import Decimal from 'decimal.js';
import AppPlug from './components/AppPlug/AppPlug';
import Header from './components/Header/Header';
import TokensTabs from './components/TokensTabs/TokensTabs';
import AppLoader from './components/UI/AppLoader/AppLoader';
import Wallet from './components/Wallet/Wallet';
import {
	comparePasswords,
	computeWalletKey,
	fetchBackground,
	getSessionPassword,
	passwordExists,
	setPassword,
	setSessionPassword,
} from './utils/utils';
import {
	updateWalletConnected,
	updateActiveWalletKey,
	updateWalletsList,
	updateWalletsListError,
	updateWalletData,
	updatePriceData,
	updateLoading,
	setConnectData,
	setWhiteList,
} from './store/actions';
import { Store } from './store/store-reducer';
import { getZanoPrice } from './api/coingecko';
import './styles/App.scss';
import PasswordPage from './components/PasswordPage/PasswordPage';
import MessageSignPage from './components/MessageSignPage/MessageSignPage';
import AliasCreatePage from './components/AliasCreatePage/AliasCreatePaget';
import ConnectPage from './components/ConnectPage/ConnectPage';
import ConnectKeyUtils from './utils/ConnectKeyUtils';
import { defaultPort } from './config/config';
import OuterConfirmation from './components/OuterConfirmation/OuterConfirmation';
import swapModalStyles from './styles/SwapModal.module.scss';
import {
	AcceptSwapReq,
	AssetWhitelistReq,
	dispatchType,
	SwapRequest,
	transferType,
} from '../types';
import { useFullscreenMac } from './hooks/useFullscreenMac';
import { ParamsTypeFormat } from './components/OuterConfirmation/OuterConfirmation.types';
import RequestAccessPage from './components/RequestAccessPage';
import { useInitialClearDeprecatedLocalData } from './hooks/useClearDeprecatedLocalData';
import { DEFAULT_FEE, ZANO_DECIMAL_POINT } from '../constants';

function getAcceptSwapFee(feePaidByInitiator: number | string | undefined) {
	if (feePaidByInitiator === undefined || feePaidByInitiator === null) {
		return undefined;
	}

	const paidByInitiator = new Decimal(String(feePaidByInitiator)).div(
		new Decimal(10).pow(ZANO_DECIMAL_POINT),
	);
	const feeLeftToFinalizer = new Decimal(DEFAULT_FEE).minus(paidByInitiator);

	return feeLeftToFinalizer.lt(0) ? '0' : feeLeftToFinalizer.toFixed();
}

function App() {
	const { state, dispatch } = useContext(Store);
	const [accessOpened, setAccessOpened] = useState(false);

	const [incorrectPassword, setIncorrectPassword] = useState(false);
	const [loggedIn, setLoggedIn] = useState(false);

	const [firstWalletLoaded, setFirstWalletLoaded] = useState(false);

	const [connectOpened, setConnectOpened] = useState(false);

	useEffect(() => {
		async function loadLogin() {
			const password = await getSessionPassword();
			setLoggedIn(!!password);
			if (password) {
				const getConnectDataResult = await ConnectKeyUtils.getConnectData(password);

				if (!getConnectDataResult.success) {
					console.error(
						'Failed to get connect data. Error code:',
						getConnectDataResult.error,
					);
					return;
				}

				const { connectData } = getConnectDataResult;

				setConnectData(dispatch as dispatchType, {
					token: String(connectData.token),
					port: String(connectData.port),
				});
			}
		}
		loadLogin();
	}, []);

	useEffect(() => {
		const checkConnection = async () => {
			if (!chrome?.runtime?.sendMessage) return;

			const walletActive = await fetchBackground({
				method: 'GET_WALLET_DATA',
			});

			updateWalletConnected(dispatch as dispatchType, !walletActive.error);
			updateLoading(dispatch as dispatchType, false);
		};

		const getWalletData = async () => {
			if (!chrome?.runtime?.sendMessage) return;

			const walletData = await fetchBackground({
				method: 'GET_WALLET_DATA',
			});

			updateWalletConnected(dispatch as dispatchType, !walletData.error);

			if (!walletData.data) {
				updateLoading(dispatch as dispatchType, false);
				return;
			}

			const {
				address,
				alias,
				aliasUnknown,
				balance,
				transactions,
				assets,
				isWatchOnly,
				isAuditable,
			} = walletData.data;

			// console.log("WALLET DATA:");
			// console.log(walletData.data);

			updateWalletData(dispatch as dispatchType, {
				address,
				alias,
				aliasUnknown,
				balance,
				assets,
				transactions,
				isWatchOnly,
				isAuditable,
			});

			updateActiveWalletKey(
				dispatch as dispatchType,
				computeWalletKey(address, !!isWatchOnly, !!isAuditable),
			);

			console.log('wallet data updated');
			updateLoading(dispatch as dispatchType, false);
			setFirstWalletLoaded(true);

			// The list only feeds the wallet switcher. Load it after the active wallet is shown,
			// so a slow or failing list cannot hold up the wallet itself.
			const walletsList = await fetchBackground({ method: 'GET_WALLETS' });

			// A wallet is open (GET_WALLET_DATA succeeded), so an empty list means it failed.
			if (Array.isArray(walletsList?.data) && walletsList.data.length > 0) {
				updateWalletsList(dispatch as dispatchType, walletsList.data);
				updateWalletsListError(dispatch as dispatchType, false);
			} else {
				updateWalletsListError(dispatch as dispatchType, true);
			}
		};

		const intervalId = setInterval(async () => {
			if (!loggedIn) {
				await checkConnection();
				return;
			}

			await getWalletData();
		}, 1000);

		return () => clearInterval(intervalId);
	}, [dispatch, state.isConnected, state.activeWalletKey, loggedIn]);

	useEffect(() => {
		async function updateWhiteList() {
			const whiteList = await fetchBackground({ method: 'GET_WHITELIST' });
			if (whiteList.data) {
				setWhiteList(dispatch as dispatchType, whiteList.data);
			}
		}
		updateWhiteList();
	}, []);

	useEffect(() => {
		getZanoPrice().then((priceData) => {
			if (priceData) {
				updatePriceData(dispatch as dispatchType, priceData);
			}
		});
	}, [dispatch]);

	const appConnected = !!(
		(state.connectCredentials?.token || ConnectKeyUtils.getConnectKeyEncrypted()) &&
		passwordExists()
	);

	useEffect(() => {
		async function modalLoad() {
			async function getTransferRequests() {
				const transferRes = await fetchBackground({
					method: 'GET_TRANSFER_REQUEST',
				});
				const transferRequests = transferRes.data;

				const tranfserPageReqs = transferRequests.map((e: transferType) => {
					const { transfer } = e;
					const transferParams = [
						{
							key: 'From',
							value: transfer.sender || '???',
						},
						{
							key: 'Amount',
							value: transfer.amount || '???',
						},
						{
							key: 'Asset',
							value: transfer?.asset?.ticker || '???',
						},
					];

					if (!transfer.destinations || transfer.destinations.length === 0) {
						transferParams.push({
							key: 'To',
							value: transfer.destination || '???',
						});
					}

					if (transfer.comment) {
						transferParams.push({ key: 'Comment', value: transfer.comment });
					}

					const destinations =
						transfer.destinations?.map(
							(d: { address: string; amount: number }, _index: number) => ({
								address: d.address,
								amount: d.amount,
							}),
						) || [];

					return {
						id: e.id,
						assetId: transfer.assetId,
						method: 'FINALIZE_TRANSFER_REQUEST',
						name: 'Transfer',
						params: transferParams,
						destinations,
						serviceEntries: transfer.service_entries,
					};
				});

				if (tranfserPageReqs && tranfserPageReqs.length > 0) {
					goTo(OuterConfirmation, { reqs: tranfserPageReqs });
				}
			}

			async function getSignRequests() {
				const response = await fetchBackground({ method: 'GET_SIGN_REQUESTS' });
				const signRequests = response.data;

				if (signRequests && signRequests.length > 0) {
					goTo(MessageSignPage, { signRequests });
				}
			}

			async function getAccessRequests() {
				const res = await fetchBackground({
					method: 'GET_ACCESS_REQUESTS',
				});

				const requests = res.data;

				if (requests && requests.length > 0 && !accessOpened) {
					setAccessOpened(true);

					goTo(RequestAccessPage, { accessRequests: requests });
				}
			}

			async function getAliasCreationRequests() {
				const response = await fetchBackground({
					method: 'GET_ALIAS_CREATE_REQUESTS',
				});

				const createRequests = response.data;

				if (createRequests && createRequests.length > 0) {
					console.log('open alias create page');
					goTo(AliasCreatePage, { createRequests });
				}
			}

			async function getIonicSwapRequests() {
				function getSwapAmountText(amount: number | Big, asset: { ticker: string }) {
					const result = (
						<>
							<span className={swapModalStyles.swapAmount}>{amount.toFixed()}</span>{' '}
							<span className={swapModalStyles.ticker} title={asset.ticker}>
								{asset.ticker}
							</span>
						</>
					);

					return result;
				}

				const ionicSwapRes = await fetchBackground({
					method: 'GET_IONIC_SWAP_REQUESTS',
				});
				const swapRequests = ionicSwapRes.data;

				const swapPageReqs = swapRequests.map((e: SwapRequest) => {
					const { swap } = e;

					const swapParams: {
						address?: string;
						receiving?: React.JSX.Element;
						sending?: React.JSX.Element;
					} | null = {};

					swapParams.address = swap.destinationAddress;

					const receivingAsset = swap.destinationAsset;
					const receivingAmount = new Big(swap.destinationAssetAmount);

					swapParams.receiving = getSwapAmountText(
						receivingAmount,
						receivingAsset as unknown as { ticker: string },
					);

					const sendingAsset = swap.currentAsset;
					const sendingAmount = new Big(swap.currentAssetAmount);

					swapParams.sending = getSwapAmountText(sendingAmount, sendingAsset);

					return {
						id: e.id,
						method: 'FINALIZE_IONIC_SWAP_REQUEST',
						name: 'Ionic Swap',
						sendingAmount: sendingAmount.toFixed(),
						sendingTicker: sendingAsset.ticker,
						assetId: swap?.currentAssetID,
						params: [
							{
								format: ParamsTypeFormat.EXPANDABLE,
								key: 'Address',
								value: swapParams.address ?? '???',
							},
							{
								key: 'Sending',
								value: swapParams.sending || '???',
							},
							{
								format: ParamsTypeFormat.ASSET_ID,
								key: 'Sending asset ID',
								value: swap.currentAssetID,
							},
							{
								key: 'Receiving',
								value: swapParams.receiving || '???',
							},
							{
								format: ParamsTypeFormat.ASSET_ID,
								key: 'Receiving asset ID',
								value: swap.destinationAssetID,
							},
						],
					};
				});

				const ionicSwapAcceptRes = await fetchBackground({
					method: 'GET_ACCEPT_IONIC_SWAP_REQUESTS',
				});
				const acceptSwapReqs = ionicSwapAcceptRes.data;

				const acceptPageReqs = (
					await Promise.all(
						acceptSwapReqs.map(async (e: AcceptSwapReq) => {
							const hex_raw_proposal = e?.hex_raw_proposal;

							const swap = e?.swapProposal;

							const swapToInitiator = swap?.to_initiator[0];
							const swapToFinalizer = swap?.to_finalizer[0];

							if (swapToInitiator === undefined || swapToFinalizer === undefined) {
								return;
							}

							const swapParams: {
								receiving?: React.JSX.Element;
								sending?: React.JSX.Element;
							} = {};

							function toBigWithDecimal(amount: Big, decimalPoint: number) {
								return new Big(amount).div(new Big(10).pow(decimalPoint));
							}

							const receivingAsset = e?.receivingAsset;
							const receivingAmount = toBigWithDecimal(
								swapToFinalizer.amount,
								receivingAsset.decimal_point,
							);

							swapParams.receiving = getSwapAmountText(
								receivingAmount,
								receivingAsset as unknown as { ticker: string },
							);

							const sendingAsset = e?.sendingAsset;
							const sendingAmount = toBigWithDecimal(
								swapToInitiator.amount,
								sendingAsset.decimal_point,
							);

							swapParams.sending = getSwapAmountText(
								sendingAmount,
								sendingAsset as unknown as { ticker: string },
							);

							return {
								id: e.id,
								method: 'FINALIZE_ACCEPT_IONIC_SWAP_REQUEST',
								name: 'Accept Ionic Swap',
								sendingAmount: sendingAmount.toFixed(),
								sendingTicker: sendingAsset.ticker,
								assetId: e.sendingAsset.asset_id,
								fee: getAcceptSwapFee(swap?.fee_paid_by_a),
								params: [
									{
										format: ParamsTypeFormat.COPYABLE,
										key: 'Hex Proposal',
										value: hex_raw_proposal ?? '???',
									},
									{
										key: 'Sending',
										value: swapParams.sending || '???',
									},
									{
										format: ParamsTypeFormat.ASSET_ID,
										key: 'Sending asset ID',
										value: sendingAsset.asset_id,
									},
									{
										key: 'Receiving',
										value: swapParams.receiving || '???',
									},
									{
										format: ParamsTypeFormat.ASSET_ID,
										key: 'Receiving asset ID',
										value: receivingAsset.asset_id,
									},
								],
							};
						}),
					)
				).filter((result) => result !== undefined);

				const pageReqs = [...swapPageReqs, ...acceptPageReqs];

				if (pageReqs && pageReqs.length > 0) {
					goTo(OuterConfirmation, { reqs: pageReqs });
				}
			}

			async function getAssetWhitelistAddRequests() {
				try {
					const response = await fetchBackground({
						method: 'GET_ASSETS_WHITELIST_ADD_REQUESTS',
					});
					const assetWhitelistAddRequests = response.data?.map(
						(request: AssetWhitelistReq) => ({
							id: request.id,
							method: 'FINALIZE_ASSETS_WHITELIST_ADD_REQUESTS',
							name: 'Confirm adding asset to whitelist',
							params: [
								{
									format: ParamsTypeFormat.EXPANDABLE,
									key: 'Asset id',
									value: request.asset_id ?? '???',
								},
								{
									key: 'Asset name',
									value: request.asset_name,
								},
							],
						}),
					);
					if (assetWhitelistAddRequests && assetWhitelistAddRequests.length > 0) {
						goTo(OuterConfirmation, { reqs: assetWhitelistAddRequests });
					}
				} catch (e) {
					console.error(e);
				}
			}

			async function getBurnAssetRequests() {
				const response = await fetchBackground({ method: 'GET_BURN_ASSET_REQUESTS' });
				const burnRequests = response.data;

				const pageReqs = burnRequests.map((e: { burn: unknown; id: string }) => {
					const data = e.burn;

					return {
						id: e.id,
						method: 'FINALIZE_BURN_ASSET_REQUEST',
						name: 'BURN_ASSET',
						params: [data],
					};
				});

				if (pageReqs.length > 0) {
					goTo(OuterConfirmation, { reqs: pageReqs });
				}
			}

			await getAccessRequests();
			await getBurnAssetRequests();
			await getAliasCreationRequests();
			await getIonicSwapRequests();
			await getSignRequests();
			await getTransferRequests();
			await getAssetWhitelistAddRequests();
		}

		if (appConnected && !connectOpened && loggedIn && state.isConnected) {
			modalLoad();
		}
	}, [appConnected, connectOpened, loggedIn, state.isConnected, state.wallet?.assets]);

	useEffect(() => {
		if (state.connectCredentials.token) {
			fetchBackground({
				method: 'SET_API_CREDENTIALS',
				credentials: {
					token: state.connectCredentials.token,
					port: state?.connectCredentials?.port || defaultPort,
				} as { token: string; port: string },
			});
		}
	}, [state.connectCredentials]);

	useInitialClearDeprecatedLocalData();
	useFullscreenMac();

	function PasswordPages() {
		return (
			<PasswordPage
				incorrectPassword={incorrectPassword}
				setIncorrectPassword={setIncorrectPassword}
				onConfirm={async (password) => {
					const compareResult = await comparePasswords(password);

					if (!compareResult.success) {
						console.error('Error comparing passwords:', compareResult.error);
						return;
					}

					const correctPassword = compareResult.doesPasswordMatch;

					if (correctPassword) {
						updateLoading(dispatch as dispatchType, true);

						setTimeout(() => {
							updateLoading(dispatch as dispatchType, false);
						}, 2000);

						setLoggedIn(true);
						setSessionPassword(password);
						const getConnectDataResult = await ConnectKeyUtils.getConnectData(password);

						if (!getConnectDataResult.success) {
							console.error(
								'Failed to get connect data. Error code:',
								getConnectDataResult.error,
							);
							return;
						}

						const { connectData } = getConnectDataResult;

						if (connectData.token) {
							setConnectData(dispatch as dispatchType, {
								token: connectData.token,
								port: connectData.port,
							});
						}
					} else {
						setIncorrectPassword(true);
					}
				}}
			/>
		);
	}

	return (
		<div className="App">
			<>
				{loggedIn && state.isConnected && <Header />}
				<AppLoader firstWalletLoaded={firstWalletLoaded} loggedIn={loggedIn} />

				{(() => {
					if (appConnected && !connectOpened) {
						if (loggedIn) {
							if (state.isConnected) {
								return (
									<div className="container">
										<Router>
											<Wallet setConnectOpened={setConnectOpened} />
											<TokensTabs />
										</Router>
									</div>
								);
							}
							return <AppPlug setConnectOpened={setConnectOpened} />;
						}
						return PasswordPages();
					}

					return (
						<ConnectPage
							passwordExists={passwordExists()}
							setConnectOpened={setConnectOpened}
							onConfirm={async (inputPassword, connectKey, walletPort) => {
								const password = inputPassword || (await getSessionPassword());
								if (!password) return;

								await setPassword(password);

								if (connectKey) {
									await ConnectKeyUtils.setConnectData(
										connectKey,
										String(walletPort),
										password,
									);
								}

								setLoggedIn(true);
								await setSessionPassword(password);
							}}
						/>
					);
				})()}
			</>
		</div>
	);
}

export default App;
