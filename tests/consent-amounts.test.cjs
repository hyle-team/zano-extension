require('./load-ts.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
	formatConsentAmount: format,
	sumConsentAmounts: sum,
} = require('../src/app/utils/consentAmounts.ts');
test('nonzero native and token fractions are never rounded away', () => {
	assert.equal(format(0.0000001, 'en-US'), '0.0000001');
	assert.equal(format('1.234567', 'en-US'), '1.234567');
	assert.equal(format('1234567.000000000001', 'en-US'), '1,234,567.000000000001');
	assert.equal(
		format('9007199254740993.000000000001', 'en-US'),
		'9,007,199,254,740,993.000000000001',
	);
});
test('grouping and decimal separators follow locale without numeric coercion', () => {
	assert.equal(format('1234567.000000000001', 'de-DE'), '1.234.567,000000000001');
	assert.equal(format('1234567.5', 'hi-IN'), '12,34,567.5');
	assert.equal(format('0', 'en-US'), '0');
	assert.equal(format('-0.1', 'en-US'), '-0.1');
});
test('multi-recipient addition is exact beyond binary float and Decimal default precision', () => {
	assert.equal(sum(['0.1', '0.2']), '0.3');
	assert.equal(
		sum(['9007199254740993.000000000001', '0.000000000001']),
		'9007199254740993.000000000002',
	);
	assert.equal(sum(Array(100).fill('0.000000000001')), '0.0000000001');
});
