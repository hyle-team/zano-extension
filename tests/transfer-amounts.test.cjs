require('./load-ts.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getTransferAmountError: error } = require('../src/background/transferAmounts.ts');
test('rejects malformed amount types and non-positive/nonfinite values', () => {
	for (const amount of [
		{},
		[],
		null,
		undefined,
		true,
		false,
		NaN,
		Infinity,
		-Infinity,
		0,
		-1,
		'',
		' ',
		'abc',
		'NaN',
		'Infinity',
		'-1',
		'0',
		'0x10',
	]) {
		assert.equal(error([{ amount }], 12), 'Invalid transfer amount(s)', String(amount));
	}
	assert.equal(error([null], 12), 'Invalid transfer amount(s)');
	assert.equal(error([], 12), 'Invalid destination(s)');
});
test('accepts exact positive decimal strings and finite numbers, including scientific notation', () => {
	for (const amount of [
		1,
		0.0000001,
		'0.000000000001',
		'1e-12',
		'1.234567',
		'100000000000000000.1',
	]) {
		assert.equal(error([{ amount }], 12), undefined, String(amount));
	}
});
test('checks precision for every recipient, including scientific notation and zero-decimal assets', () => {
	assert.equal(error([{ amount: 1 }, { amount: {} }], 12), 'Invalid transfer amount(s)');
	assert.equal(error([{ amount: '1e-13' }], 12), 'Invalid decimal amount(s)');
	assert.equal(error([{ amount: '1.0000001' }], 6), 'Invalid decimal amount(s)');
	assert.equal(error([{ amount: '1.0' }], 0), undefined);
	assert.equal(error([{ amount: '0.1' }], 0), 'Invalid decimal amount(s)');
});
