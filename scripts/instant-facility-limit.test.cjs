const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  INSTANT_FACILITY_MAX_AMOUNT,
  INSTANT_FACILITY_SAVINGS_RATE,
  calculateSharedInstantFacility,
} = require('../lib/instant-facility-limit');

test('shared facility is 30% of savings, capped at KES 100,000', () => {
  assert.equal(INSTANT_FACILITY_SAVINGS_RATE, 30);
  assert.equal(INSTANT_FACILITY_MAX_AMOUNT, 100000);
  assert.equal(calculateSharedInstantFacility({ savings_balance: 200000 }).combinedLimit, 60000);
  assert.equal(calculateSharedInstantFacility({ savings_balance: 500000 }).combinedLimit, 100000);
});

test('active and pending instant and advance balances reduce the shared availability', () => {
  const result = calculateSharedInstantFacility({
    savings_balance: 400000,
    active_advance_balance: 10000,
    active_instant_balance: 25000,
    pending_advance_amount: 5000,
    pending_instant_amount: 10000,
  });
  assert.equal(result.combinedLimit, 100000);
  assert.equal(result.combinedOutstanding, 35000);
  assert.equal(result.combinedPending, 15000);
  assert.equal(result.availableLimit, 50000);
});

test('shared availability never drops below zero and savings limit rounds down to whole shillings', () => {
  assert.equal(calculateSharedInstantFacility({ savings_balance: 9999 }).combinedLimit, 2999);
  assert.equal(calculateSharedInstantFacility({ savings_balance: 10000, active_instant_balance: 10000 }).availableLimit, 0);
});
