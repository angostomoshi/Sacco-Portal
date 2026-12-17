const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePortalRole, hasPortalPermission, isStaffRole } = require('./admin-rbac');

test('normalizes supported staff role labels', () => {
  assert.equal(normalizePortalRole('Administrator'), 'ADMIN');
  assert.equal(normalizePortalRole('Super Administrator'), 'SUPER_ADMIN');
  assert.equal(normalizePortalRole(null), 'USER');
});

test('keeps member accounts out of admin permissions', () => {
  assert.equal(isStaffRole('USER'), false);
  assert.equal(hasPortalPermission('USER', 'admin:overview:read'), false);
});

test('gives functional roles only their relevant read access', () => {
  assert.equal(hasPortalPermission('LOANS_OFFICER', 'admin:loans:read'), true);
  assert.equal(hasPortalPermission('LOANS_OFFICER', 'admin:finance:read'), false);
  assert.equal(hasPortalPermission('FINANCE_OFFICER', 'admin:finance:read'), true);
  assert.equal(hasPortalPermission('FINANCE_OFFICER', 'admin:loans:read'), false);
});

test('allows administrators to assign roles as requested', () => {
  assert.equal(hasPortalPermission('SUPER_ADMIN', 'admin:roles:manage'), true);
  assert.equal(hasPortalPermission('ADMIN', 'admin:roles:manage'), true);
});
