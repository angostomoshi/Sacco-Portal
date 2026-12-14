function resolveInstantLoanPaymentSplit(rawMode, monthlyRepayment, rawExp, rawPincome) {
  const modeKey = String(rawMode || 'N/A').trim().toLowerCase().replace(/[^a-z]/g, '');
  const modes = {
    na: 'N/A',
    checkoff: 'Check off',
    offline: 'Offline',
    hybrid: 'Hybrid',
    dividend: 'Dividend',
  };
  const payMode = modes[modeKey];
  if (!payMode) {
    return { valid: false, payMode: 'N/A', exp: 0, pincome: 0, message: 'Select a valid instant-loan pay mode.' };
  }

  const repayment = Number(monthlyRepayment || 0);
  const repaymentCents = Math.round(repayment * 100);
  if (payMode === 'Check off') {
    return { valid: true, payMode, exp: repaymentCents / 100, pincome: 0 };
  }
  if (payMode === 'Offline') {
    return { valid: true, payMode, exp: 0, pincome: repaymentCents / 100 };
  }
  if (payMode !== 'Hybrid') {
    return { valid: true, payMode, exp: 0, pincome: 0 };
  }

  const checkoff = Number(rawExp);
  const offline = Number(rawPincome);
  if (rawExp === undefined || rawExp === null || rawExp === ''
      || rawPincome === undefined || rawPincome === null || rawPincome === ''
      || !Number.isFinite(checkoff) || !Number.isFinite(offline)
      || checkoff <= 0 || offline <= 0
      || !Number.isInteger(checkoff) || !Number.isInteger(offline)) {
    return {
      valid: false,
      payMode,
      exp: 0,
      pincome: 0,
      message: 'Hybrid repayment requires positive whole-shilling monthly amounts for both Check off and Offline.',
    };
  }

  const checkoffCents = Math.round(checkoff * 100);
  const offlineCents = Math.round(offline * 100);
  if (checkoffCents + offlineCents !== repaymentCents) {
    return {
      valid: false,
      payMode,
      exp: 0,
      pincome: 0,
      message: 'The monthly Check-off and Offline amounts must add up to the monthly repayment.',
    };
  }
  return { valid: true, payMode, exp: checkoffCents / 100, pincome: offlineCents / 100 };
}

module.exports = { resolveInstantLoanPaymentSplit };
