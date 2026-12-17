'use strict';

function normalizeKenyanPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  return '';
}

function phoneMatches(input, registered) {
  const left = normalizeKenyanPhone(input);
  const right = normalizeKenyanPhone(registered);
  return Boolean(left && right && left === right);
}

function emailMatches(input, registered) {
  const left = String(input || '').trim().toLowerCase();
  const right = String(registered || '').trim().toLowerCase();
  return Boolean(left && right && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(right) && left === right);
}

module.exports = { normalizeKenyanPhone, phoneMatches, emailMatches };
