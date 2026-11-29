import Decimal from 'decimal.js';

export function getTransferAmountError(
	destinations: unknown,
	decimalPoint: number,
): string | undefined {
	if (!Array.isArray(destinations) || destinations.length === 0) return 'Invalid destination(s)';
	for (const destination of destinations) {
		const amount = destination?.amount;
		if (
			(typeof amount !== 'number' && typeof amount !== 'string') ||
			(typeof amount === 'string' &&
				!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(amount))
		) {
			return 'Invalid transfer amount(s)';
		}
		try {
			const value = new Decimal(amount);
			if (!value.isFinite() || !value.isPositive() || value.isZero())
				return 'Invalid transfer amount(s)';
			if (value.decimalPlaces() > decimalPoint) return 'Invalid decimal amount(s)';
		} catch {
			return 'Invalid transfer amount(s)';
		}
	}
	return undefined;
}
