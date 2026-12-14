const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveInstantLoanPaymentSplit } = require('../lib/instant-loan-payment-split');

test('Check off assigns the full monthly installment to exp', () => {
  assert.deepEqual(resolveInstantLoanPaymentSplit('Check off', 3784), {
    valid: true,
    payMode: 'Check off',
    exp: 3784,
    pincome: 0,
  });
});

test('Offline assigns the full monthly installment to pincome', () => {
  assert.deepEqual(resolveInstantLoanPaymentSplit('offline', 3784), {
    valid: true,
    payMode: 'Offline',
    exp: 0,
    pincome: 3784,
  });
});

test('Hybrid accepts portions that add up to the monthly installment', () => {
  assert.deepEqual(resolveInstantLoanPaymentSplit('hybrid', 3784, 2500, 1284), {
    valid: true,
    payMode: 'Hybrid',
    exp: 2500,
    pincome: 1284,
  });
});

test('Hybrid rejects portions that do not add up exactly to the monthly installment', () => {
  const result = resolveInstantLoanPaymentSplit('hybrid', 3784, 2500, 1283);
  assert.equal(result.valid, false);
  assert.match(result.message, /must add up to the monthly repayment/i);
});

test('Hybrid rejects negative repayment portions', () => {
  const result = resolveInstantLoanPaymentSplit('hybrid', 3784, 4000, -216);
  assert.equal(result.valid, false);
});

test('Hybrid rejects cents even when portions sum to the repayment', () => {
  const result = resolveInstantLoanPaymentSplit('hybrid', 3784, 2500.5, 1283.5);
  assert.equal(result.valid, false);
  assert.match(result.message, /whole-shilling/i);
});

test('N/A and Dividend remain compatible with their existing modes', () => {
  assert.equal(resolveInstantLoanPaymentSplit('N/A', 1000).valid, true);
  assert.equal(resolveInstantLoanPaymentSplit('Dividend', 1000).valid, true);
});
