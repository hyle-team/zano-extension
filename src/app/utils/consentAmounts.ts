import Big from 'big.js';

// Keep decimal strings out of Number, including when summing many destinations.
export function sumConsentAmounts(amounts: Array<string | number>): string {
	return amounts.reduce((sum, amount) => sum.plus(amount), new Big(0)).toFixed();
}

export function formatConsentAmount(amount: string | number, locale?: string): string {
	const [integer, fraction] = new Big(amount).toFixed().split('.');
	const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
	const grouped = formatter.format(integer === '-0' ? -0 : BigInt(integer));
	if (!fraction) return grouped;
	const separator =
		new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')
			?.value ?? '.';
	const digits = new Intl.NumberFormat(locale, { useGrouping: false });
	return `${grouped}${separator}${fraction.replace(/\d/g, (digit) => digits.format(Number(digit)))}`;
}
