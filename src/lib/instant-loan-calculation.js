function calculateInstantLoanRepayment(amount, periodMonths, monthlyInterestRate = 4.5) {
  const principal = Number(amount || 0);
  const months = Number(periodMonths || 0);
  const rate = Number(monthlyInterestRate || 0);

  if (!Number.isFinite(principal) || !Number.isInteger(months) || months <= 0
      || !Number.isFinite(rate) || rate < 0) {
    throw new Error('A valid principal, repayment period, and interest rate are required.');
  }

  const totalInterestCents = Math.round(principal * (rate / 100) * months * 100);
  const exactTotalCents = Math.round(principal * 100) + totalInterestCents;
  const monthlyRepayment = Math.ceil(exactTotalCents / (months * 100));
  const totalAmount = monthlyRepayment * months;
  const totalInterest = totalInterestCents / 100;
  const exactTotalAmount = exactTotalCents / 100;
  const roundingAdjustment = Math.round((totalAmount - exactTotalAmount) * 100) / 100;

  return {
    totalInterest,
    exactTotalAmount,
    totalAmount,
    monthlyRepayment,
    roundingAdjustment,
  };
}

module.exports = { calculateInstantLoanRepayment };
