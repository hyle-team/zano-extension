import React, { useState, useEffect, useContext, useMemo, useRef, useCallback } from 'react';
import { getCurrent, goBack } from 'react-chrome-extension-router';
import Decimal from 'decimal.js';
import Button, { ButtonThemes } from '../UI/Button/Button';
import styles from './OuterConfirmation.module.scss';
import {
	fetchBackground,
	getAvailableZanoBalance,
	hasServiceEntryFlag,
	shortenAddress,
} from '../../utils/utils';
import arrowIcon from '../../assets/svg/arrow-blue.svg';
import InfoTooltip from '../UI/InfoTooltip';
import { BurnAssetDataType, serviceEntriesType } from '../../../types';
import {
	DEFAULT_FEE,
	SERVICE_ENTRY_FLAGS,
	SERVICE_ENTRY_IDS,
	VISIBLE_ATTACHMENTS_LIMIT,
	ZANO_ASSET_ID,
} from '../../../constants';
import { Store } from '../../store/store-reducer';
import WhitelistIconImage from '../UI/WhitelistIconImage';
import ExpandableParam from './ui/ExpandableParam/ExpandableParam';
import { ParamsTypeFormat } from './OuterConfirmation.types';
import { ExpandableAssetId } from './ui/ExpandableAssetId/ExpandableAssetId';
import { CopyableParam } from './ui/CopyableParam/CopyableParam';
import { useRequestConfirmationScreen } from '../../hooks/useRequestConfirmationScreen';

interface ParamsType {
	format?: ParamsTypeFormat;
	key: string;
	value: string;
}

interface DestionationType {
	address: string;
	amount: string;
}

const SCROLL_BOTTOM_THRESHOLD = 4;

const OuterConfirmation = () => {
	const { state } = useContext(Store);
	const { props } = getCurrent();
	const { reqs } = props;

	useRequestConfirmationScreen();

	const [reqIndex, setReqIndex] = useState(0);
	const [accepting, setAccepting] = useState(false);
	const [denying, setDenying] = useState(false);
	const [showFullItems, setShowFullItems] = useState(false);
	const [showFullComment, setShowFullComment] = useState(false);
	const [showAllAttachments, setShowAllAttachments] = useState(false);
	const [hasReachedBottom, setHasReachedBottom] = useState(false);

	const scrollContainerRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);

	const req = reqs[reqIndex] || {};
	const {
		id,
		name,
		params,
		method,
		destinations,
		assetId,
		sendingAmount,
		sendingTicker,
		fee: reqFee,
		serviceEntries,
	} = req;

	const isTransferMethod = name?.toLowerCase() === 'transfer';
	const isBurnMethod = name?.toLowerCase() === 'burn_asset';
	const isAcceptSwapMethod = method === 'FINALIZE_ACCEPT_IONIC_SWAP_REQUEST';
	const isIonicSwapMethod = method === 'FINALIZE_IONIC_SWAP_REQUEST' || isAcceptSwapMethod;

	const isMultipleDestinations = destinations && destinations.length > 0;

	const attachments: serviceEntriesType[] = Array.isArray(serviceEntries) ? serviceEntries : [];
	const hasUnencryptedAttachment = attachments.some(
		(entry) => !hasServiceEntryFlag(entry?.flags, SERVICE_ENTRY_FLAGS.ENCRYPT_BODY),
	);
	const hasMarketplaceAttachment = attachments.some(
		(entry) => entry?.service_id === SERVICE_ENTRY_IDS.MARKETPLACE,
	);
	const hasBridgeAttachment = attachments.some(
		(entry) => entry?.service_id === SERVICE_ENTRY_IDS.BRIDGE,
	);
	const hasHiddenAttachments = attachments.length > VISIBLE_ATTACHMENTS_LIMIT;
	const visibleAttachments =
		hasHiddenAttachments && !showAllAttachments
			? attachments.slice(0, VISIBLE_ATTACHMENTS_LIMIT)
			: attachments;

	const transactionParams = params
		? Object.fromEntries((params as ParamsType[]).map((item) => [item.key, item.value]))
		: {};

	const totalAmount = Number(
		isMultipleDestinations
			? destinations.reduce(
					(sum: number, dest: { amount: number }) => sum + Number(dest.amount),
					0,
				)
			: transactionParams.Amount,
	).toLocaleString();

	const trackReachedBottom = useCallback(() => {
		const container = scrollContainerRef.current;

		if (!container) {
			return;
		}

		const distanceToBottom =
			container.scrollHeight - container.scrollTop - container.clientHeight;

		if (distanceToBottom <= SCROLL_BOTTOM_THRESHOLD) {
			setHasReachedBottom(true);
		}
	}, []);

	function scrollToBottom() {
		const container = scrollContainerRef.current;

		if (!container) {
			return;
		}

		container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
	}

	function resetExpandedSections() {
		setShowFullItems(false);
		setShowFullComment(false);
		setShowAllAttachments(false);
		scrollContainerRef.current?.scrollTo({ top: 0 });
	}

	useEffect(() => {
		setReqIndex(0);
	}, [reqs]);

	useEffect(() => {
		resetExpandedSections();
		setHasReachedBottom(false);
	}, [id]);

	useEffect(() => {
		trackReachedBottom();
	}, [id, showFullItems, showFullComment, showAllAttachments, trackReachedBottom]);

	useEffect(() => {
		const content = contentRef.current;

		if (!content || typeof ResizeObserver === 'undefined') {
			return undefined;
		}

		const observer = new ResizeObserver(() => trackReachedBottom());

		observer.observe(content);

		return () => observer.disconnect();
	}, [trackReachedBottom]);

	function nextRequest() {
		if (reqIndex < reqs.length - 1) {
			setReqIndex(reqIndex + 1);
		} else {
			goBack();
		}
	}

	async function acceptClick() {
		setAccepting(true);
		await fetchBackground({ method, id, success: true });
		setAccepting(false);
		nextRequest();
	}

	async function denyClick() {
		setDenying(true);
		await fetchBackground({ method, id, success: false });
		setDenying(false);
		nextRequest();
	}

	const getConfirmationName = () => {
		if (isTransferMethod) {
			return 'Please confirm the transfer details';
		}
		if (isBurnMethod) {
			return 'BURN ASSET';
		}
		return name;
	};

	const acceptSwapFee = Number(reqFee);
	const fee =
		isAcceptSwapMethod && Number.isFinite(acceptSwapFee) && acceptSwapFee >= 0
			? acceptSwapFee
			: DEFAULT_FEE;
	const showFee = fee > 0;
	const zanoBalance = getAvailableZanoBalance(state.wallet);
	const rawTotalAmount = isMultipleDestinations
		? destinations.reduce(
				(sum: Decimal, dest: { amount: string }) => sum.plus(new Decimal(dest.amount || 0)),
				new Decimal(0),
			)
		: new Decimal(transactionParams.Amount || 0);

	const sendingAsset = state.wallet?.assets?.find((a) => a.assetId === assetId);
	const assetBalance =
		assetId === ZANO_ASSET_ID
			? zanoBalance
			: new Decimal(sendingAsset?.unlockedBalance ?? sendingAsset?.balance ?? 0);
	const feeBig = new Decimal(fee);
	const feeText = feeBig.toFixed();
	const swapAmount = new Decimal(sendingAmount || 0);
	const isSendingZano = assetId === ZANO_ASSET_ID;
	const swapTotalContent = (
		<>
			<p>
				{(isSendingZano ? swapAmount.plus(feeBig) : swapAmount).toFixed()}
				{sendingTicker && (
					<>
						{' '}
						<span className={styles.ticker} title={sendingTicker}>
							{sendingTicker}
						</span>
					</>
				)}
			</p>
			{!isSendingZano && showFee && <p>{feeText} ZANO</p>}
		</>
	);

	const notEnoughFee = useMemo(() => {
		return zanoBalance.lessThan(feeBig);
	}, [zanoBalance, feeBig]);

	const notEnoughAmount = useMemo(() => {
		if (!isTransferMethod) return false;

		if (assetId === ZANO_ASSET_ID) {
			return zanoBalance.lessThan(rawTotalAmount.plus(feeBig));
		}

		return assetBalance.lessThan(rawTotalAmount);
	}, [isTransferMethod, assetId, zanoBalance, assetBalance, rawTotalAmount, feeBig]);

	const notEnoughSwapAmount = useMemo(() => {
		if (!isIonicSwapMethod) return false;

		if (assetId === ZANO_ASSET_ID) {
			return zanoBalance.lessThan(swapAmount.plus(feeBig));
		}

		return assetBalance.lessThan(swapAmount);
	}, [isIonicSwapMethod, assetId, assetBalance, swapAmount, zanoBalance, feeBig]);

	const disabled = accepting || denying;
	const insufficientBalance =
		notEnoughFee ||
		(isTransferMethod && notEnoughAmount) ||
		(isIonicSwapMethod && notEnoughSwapAmount);

	const getConfirmationContent = () => {
		if (isTransferMethod) {
			return (
				<>
					<div className={styles.confirmation__block}>
						<ExpandableParam label="From" value={transactionParams?.From ?? ''} />
						<div className={styles.row}>
							<h5>Asset</h5>
							<p className={styles.asset}>
								<WhitelistIconImage width={18} height={18} asset={{ assetId }} />{' '}
								{transactionParams?.Asset}
							</p>
						</div>
						<div className={styles.row}>
							<h5>Amount</h5>
							<p>{totalAmount}</p>
						</div>

						<div className={styles.col}>
							<h5>Comment</h5>
							<p>
								{transactionParams?.Comment?.length > 60 && !showFullComment ? (
									<>
										{transactionParams?.Comment?.slice(0, 60)}...
										<button
											className={styles.commentBtn}
											onClick={() => setShowFullComment(true)}
										>
											Show more
										</button>
									</>
								) : (
									<>
										{transactionParams?.Comment}
										{showFullComment && (
											<button
												className={`${styles.commentBtn} ${styles.less}`}
												onClick={() => setShowFullComment(false)}
											>
												Show less
											</button>
										)}
									</>
								)}
							</p>
						</div>
					</div>

					<div className={styles.confirmation__block}>
						{isMultipleDestinations ? (
							<div className={styles.row}>
								<h5>To</h5>
								<p>{destinations?.length} addresses</p>
							</div>
						) : (
							<>
								<ExpandableParam label="To" value={transactionParams?.To ?? ''} />
								<div className={styles.row}>
									<h5>Amount</h5>
									<p>{totalAmount}</p>
								</div>
							</>
						)}
					</div>

					{isMultipleDestinations && (
						<>
							<button
								onClick={() => setShowFullItems((prev) => !prev)}
								className={styles.confirmation__showAddressesBtn}
							>
								Show addresses{' '}
								<img
									style={{ transform: `rotate(${showFullItems ? '180deg' : 0})` }}
									width={18}
									src={arrowIcon}
									alt="arrow"
								/>
							</button>

							{showFullItems &&
								destinations?.map((item: DestionationType, idx: number) => (
									<div
										className={styles.confirmation__destinationWrapper}
										key={idx}
									>
										<p className={styles.title}>RECIPIENT {idx + 1}</p>

										<div className={styles.confirmation__block}>
											<ExpandableParam label="To" value={item.address} />

											<div className={styles.row}>
												<h5>Amount</h5>
												<p>{item.amount}</p>
											</div>
										</div>
									</div>
								))}
						</>
					)}

					{attachments.length > 0 && (
						<div className={styles.confirmation__attachments}>
							<div className={styles.attachmentsHeader}>
								<span>Attachments</span>
								{attachments.length > 1 && (
									<span className={styles.attachmentsCount}>
										{attachments.length}
									</span>
								)}
							</div>

							{hasUnencryptedAttachment && (
								<p className={`${styles.warning} ${styles.danger}`}>
									These attachments may be partially or fully unencrypted and will
									become publicly visible once the transaction is executed.
								</p>
							)}

							{hasMarketplaceAttachment && (
								<p className={`${styles.warning} ${styles.caution}`}>
									This transaction will perform an action on the onchain
									marketplace.
								</p>
							)}

							{hasBridgeAttachment && (
								<p className={`${styles.warning} ${styles.caution}`}>
									This transaction will interact with the Ethereum Bridge.
								</p>
							)}

							{visibleAttachments.map((item, idx) => (
								<div className={styles.confirmation__destinationWrapper} key={idx}>
									{attachments.length > 1 && (
										<p className={styles.title}>Attachment {idx + 1}</p>
									)}

									<div className={styles.confirmation__block}>
										<div className={styles.row}>
											<h5>Service Id</h5>
											<p>{item.service_id}</p>
										</div>
										{item.instruction && (
											<div className={styles.row}>
												<h5>Instruction</h5>
												<p>{item.instruction}</p>
											</div>
										)}
										<div className={styles.row}>
											<h5>Flags</h5>
											<p>{item.flags ?? 0}</p>
										</div>
										<ExpandableParam
											label="Body"
											value={item.body ?? ''}
											prefixLength={8}
											suffixLength={8}
										/>
										{item.security && (
											<ExpandableParam
												label="Security"
												value={item.security}
												prefixLength={8}
												suffixLength={8}
											/>
										)}
									</div>
								</div>
							))}

							{hasHiddenAttachments && (
								<button
									onClick={() => setShowAllAttachments((prev) => !prev)}
									className={styles.confirmation__showAddressesBtn}
								>
									{showAllAttachments
										? 'Show less'
										: `Show all ${attachments.length} attachments`}{' '}
									<img
										style={{
											transform: `rotate(${showAllAttachments ? '180deg' : 0})`,
										}}
										width={18}
										src={arrowIcon}
										alt="arrow"
									/>
								</button>
							)}
						</div>
					)}
				</>
			);
		}
		if (isBurnMethod) {
			const {
				assetId,
				burnAmount,
				nativeAmount,
				pointTxToAddress,
				serviceEntries,
			}: BurnAssetDataType = params[0];
			const showNativeAmount =
				(typeof nativeAmount === 'string' || typeof nativeAmount === 'number') &&
				Number(nativeAmount) > 0;

			return (
				<>
					<div className={styles.confirmation__block}>
						<ExpandableAssetId label="Asset" value={assetId} />
						<div className={styles.row}>
							<h5>Burn Amount</h5>
							<p>{burnAmount}</p>
						</div>

						{showNativeAmount && (
							<div className={styles.row}>
								<h5>Native Amount</h5>
								<p>{nativeAmount}</p>
							</div>
						)}

						{pointTxToAddress && (
							<ExpandableParam
								label="Send Tx To"
								value={pointTxToAddress}
								prefixLength={8}
								suffixLength={8}
							/>
						)}
					</div>

					{serviceEntries && (
						<button
							onClick={() => setShowFullItems((prev) => !prev)}
							className={styles.confirmation__showAddressesBtn}
						>
							Show service entries{' '}
							<img
								style={{ transform: `rotate(${showFullItems ? '180deg' : 0})` }}
								width={18}
								src={arrowIcon}
								alt="arrow"
							/>
						</button>
					)}

					{showFullItems &&
						serviceEntries?.map((item, idx) => {
							const dataLength = serviceEntries?.length || 1;

							return (
								<div className={styles.confirmation__destinationWrapper} key={idx}>
									{dataLength > 1 && (
										<p className={styles.title}>Service Entries {idx + 1}</p>
									)}

									<div className={styles.confirmation__block}>
										<div className={styles.row}>
											<h5>Body</h5>
											<p>{shortenAddress(item.body, 6, 6)}</p>
										</div>
										<div className={styles.row}>
											<h5>Flags</h5>
											<p>{item.flags}</p>
										</div>
										<div className={styles.row}>
											<h5>Instruction</h5>
											<p>{item.instruction}</p>
										</div>
										{item.security && (
											<div className={styles.row}>
												<h5>Security</h5>
												<p>{shortenAddress(item.security, 6, 6)}</p>
											</div>
										)}
										<div className={styles.row}>
											<h5>Service Id</h5>
											<p>{item.service_id}</p>
										</div>
									</div>
								</div>
							);
						})}
				</>
			);
		}

		return (
			<div>
				<div className={styles.confirmation__block}>
					{Array.isArray(params) &&
						params?.map((item: ParamsType, idx: number) => {
							if (item.format === ParamsTypeFormat.EXPANDABLE) {
								return (
									<ExpandableParam
										key={idx}
										label={item.key}
										value={item.value}
										prefixLength={10}
										suffixLength={10}
									/>
								);
							}

							if (item.format === ParamsTypeFormat.ASSET_ID) {
								return <ExpandableAssetId key={idx} value={item.value} />;
							}

							if (item.format === ParamsTypeFormat.COPYABLE) {
								return (
									<CopyableParam
										key={idx}
										label={item.key}
										value={item.value}
										prefixLength={8}
										suffixLength={8}
									/>
								);
							}

							return (
								<div key={idx} className={styles.row}>
									<h5>{item.key}</h5>
									<p>{item.value}</p>
								</div>
							);
						})}
				</div>
			</div>
		);
	};

	if (!req) {
		return <div>No request found.</div>;
	}

	return (
		<div className={styles.confirmation} ref={scrollContainerRef} onScroll={trackReachedBottom}>
			<h3 className={styles.confirmation__title}>Request Confirmation</h3>
			<h5 className={styles.confirmation__subtitle}>{getConfirmationName()}</h5>

			<div className={styles.confirmation__content} ref={contentRef}>
				{getConfirmationContent()}
			</div>

			<div className={styles.confirmation__bottom}>
				{(isTransferMethod || isBurnMethod || isIonicSwapMethod) && (
					<>
						{showFee && (
							<div className={styles.confirmation__bottom_row}>
								<h5 className={styles.label}>
									Transaction fee <InfoTooltip title="Total network fee" />
								</h5>
								<p
									className={`${styles.value} ${notEnoughFee ? styles.error : ''}`}
								>
									{feeText} ZANO
								</p>
							</div>
						)}

						{(isTransferMethod || isIonicSwapMethod) && (
							<>
								{showFee && <div className={styles.divider} />}

								<div
									className={`${styles.confirmation__bottom_row} ${styles.total}`}
								>
									<h5 className={styles.label}>Total</h5>
									<div
										className={`${styles.value} ${styles.totalValue} ${(isTransferMethod ? notEnoughAmount : notEnoughSwapAmount) ? styles.error : ''}`}
									>
										{isTransferMethod ? <p>{totalAmount}</p> : swapTotalContent}
									</div>
								</div>

								{insufficientBalance && (
									<div className={styles.confirmation__bottom_error}>
										Insufficient balance
									</div>
								)}
							</>
						)}
					</>
				)}

				{!hasReachedBottom && (
					<button
						type="button"
						className={styles.confirmation__bottom_hint}
						onClick={scrollToBottom}
					>
						Scroll down to confirm
					</button>
				)}

				<div className={styles.confirmation__bottom_buttons}>
					<div className={styles.content}>
						<Button
							className={styles.btn}
							disabled={disabled}
							theme={ButtonThemes.Outline}
							onClick={denyClick}
						>
							Cancel
						</Button>

						<Button
							className={styles.btn}
							disabled={disabled || insufficientBalance || !hasReachedBottom}
							onClick={acceptClick}
						>
							Confirm
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
};

export default OuterConfirmation;
