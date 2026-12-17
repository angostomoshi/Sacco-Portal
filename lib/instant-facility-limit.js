const INSTANT_FACILITY_MAX_AMOUNT = 100000;
const INSTANT_FACILITY_SAVINGS_RATE = 30;

function calculateSharedInstantFacility(eligibility = {}) {
  const savingsBalance = Math.max(0, Number(eligibility.savings_balance || 0));
  const savingsBasedLimit = Math.floor(savingsBalance * (INSTANT_FACILITY_SAVINGS_RATE / 100));
  const combinedLimit = Math.min(INSTANT_FACILITY_MAX_AMOUNT, savingsBasedLimit);
  const activeAdvanceBalance = Math.max(0, Number(eligibility.active_advance_balance || 0));
  const activeInstantBalance = Math.max(0, Number(eligibility.active_instant_balance || 0));
  const pendingAdvanceAmount = Math.max(0, Number(eligibility.pending_advance_amount || 0));
  const pendingInstantAmount = Math.max(0, Number(eligibility.pending_instant_amount || 0));
  const combinedOutstanding = activeAdvanceBalance + activeInstantBalance;
  const combinedPending = pendingAdvanceAmount + pendingInstantAmount;

  return {
    savingsBalance,
    savingsBasedLimit,
    combinedLimit,
    activeAdvanceBalance,
    activeInstantBalance,
    pendingAdvanceAmount,
    pendingInstantAmount,
    combinedOutstanding,
    combinedPending,
    availableLimit: Math.max(0, combinedLimit - combinedOutstanding - combinedPending),
  };
}

module.exports = {
  INSTANT_FACILITY_MAX_AMOUNT,
  INSTANT_FACILITY_SAVINGS_RATE,
  calculateSharedInstantFacility,
};
