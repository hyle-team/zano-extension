import Big from 'big.js';

type AssetInfo = { result?: { status?: string; asset_descriptor?: { decimal_point?: number } } };

// Deduplicate each refresh; retry failures on the next refresh, including after
// a node/wallet switch. Never replace missing metadata with guessed precision.
export async function resolveHistoryDecimals(
	assetIds: string[],
	known: Map<string, number>,
	fetchAssetInfo: (assetId: string) => Promise<AssetInfo>,
): Promise<Map<string, number>> {
	const decimals = new Map(known);
	for (const id of new Set(assetIds)) {
		if (decimals.has(id)) continue;
		try {
			const info = await fetchAssetInfo(id);
			const precision = info.result?.asset_descriptor?.decimal_point;
			if (
				info.result?.status === 'OK' &&
				typeof precision === 'number' &&
				Number.isInteger(precision) &&
				precision >= 0 &&
				precision <= 18
			) {
				decimals.set(id, precision);
			}
		} catch {
			// Keep the balance/history available; this amount is shown as N/A.
		}
	}
	return decimals;
}

export function formatHistoryAmount(amount: string | number, decimals: number | undefined): string {
	return decimals === undefined
		? 'N/A'
		: new Big(amount).div(new Big(10).pow(decimals)).toString();
}
