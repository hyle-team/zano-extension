require('./load-ts.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Big = require('big.js');
const {
	resolveHistoryDecimals: resolve,
	formatHistoryAmount: format,
} = require('../src/background/historyDecimals.ts');
test('known zero decimals survive, missing six decimals resolve once for repeated history entries', async () => {
	const calls = [];
	const result = await resolve(['zero', 'six', 'six'], new Map([['zero', 0]]), async (id) => {
		calls.push(id);
		return { result: { status: 'OK', asset_descriptor: { decimal_point: 6 } } };
	});
	assert.deepEqual(calls, ['six']);
	assert.equal(new Big(7).div(new Big(10).pow(result.get('zero'))).toString(), '7');
	assert.equal(new Big(1234567).div(new Big(10).pow(result.get('six'))).toString(), '1.234567');
});
test('unknown/invalid descriptors fail rather than displaying a guessed amount', async () => {
	for (const result of [
		{ status: 'NOT_FOUND', asset_descriptor: { decimal_point: 0 } },
		{ status: 'OK', asset_descriptor: {} },
		{ status: 'OK', asset_descriptor: { decimal_point: -1 } },
		{ status: 'OK', asset_descriptor: { decimal_point: 1.5 } },
		{ status: 'OK', asset_descriptor: { decimal_point: 100 } },
	])
		assert.equal(
			(await resolve(['missing'], new Map(), async () => ({ result }))).has('missing'),
			false,
		);
});
test('failed lookups do not poison the next refresh', async () => {
	assert.equal(
		(
			await resolve(['six'], new Map(), async () => {
				throw new Error('offline');
			})
		).has('six'),
		false,
	);
	assert.equal(format(1234567, undefined), 'N/A');
	assert.equal(format(1234567, 6), '1.234567');
	assert.equal(format(7, 0), '7');
	const result = await resolve(['six'], new Map(), async () => ({
		result: { status: 'OK', asset_descriptor: { decimal_point: 6 } },
	}));
	assert.equal(result.get('six'), 6);
});
