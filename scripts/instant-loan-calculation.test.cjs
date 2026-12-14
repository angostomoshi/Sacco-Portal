const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateInstantLoanRepayment } = require('../src/lib/instant-loan-calculation');

test('keeps an exact whole-shilling monthly repayment unchanged', () => {
  assert.deepEqual(calculateInstantLoanRepayment(10000, 1), {
    totalInterest: 450,
    exactTotalAmount: 10450,
    totalAmount: 10450,
    monthlyRepayment: 10450,
    roundingAdjustment: 0,
  });
});

test('rounds the installment upward and uses that same amount each month', () => {
  assert.deepEqual(calculateInstantLoanRepayment(10000, 6), {
    totalInterest: 2700,
    exactTotalAmount: 12700,
    totalAmount: 12702,
    monthlyRepayment: 2117,
    roundingAdjustment: 2,
  });
});

test('rounds fractional-cent total repayment up to a whole-shilling installment', () => {
  assert.deepEqual(calculateInstantLoanRepayment(1001, 2), {
    totalInterest: 90.09,
    exactTotalAmount: 1091.09,
    totalAmount: 1092,
    monthlyRepayment: 546,
    roundingAdjustment: 0.91,
  });
});

test('rejects invalid repayment terms', () => {
  assert.throws(() => calculateInstantLoanRepayment(1000, 0), /valid principal/i);
  assert.throws(() => calculateInstantLoanRepayment(1000, 1.5), /valid principal/i);
});
