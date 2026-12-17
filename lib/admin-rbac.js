const ROLE_ALIASES = Object.freeze({
  SUPERADMIN: 'SUPER_ADMIN',
  SUPER_ADMINISTRATOR: 'SUPER_ADMIN',
  ADMINISTRATOR: 'ADMIN',
  LOAN_OFFICER: 'LOANS_OFFICER',
  FINANCE: 'FINANCE_OFFICER',
  COMMUNICATIONS_OFFICER: 'COMMUNICATIONS',
});

const ROLE_PERMISSIONS = Object.freeze({
  SUPER_ADMIN: ['admin:overview:read', 'admin:members:read', 'admin:members:write', 'admin:loans:read', 'admin:finance:read', 'admin:communications:read', 'admin:audit:read', 'admin:roles:manage'],
  ADMIN: ['admin:overview:read', 'admin:members:read', 'admin:members:write', 'admin:loans:read', 'admin:finance:read', 'admin:communications:read', 'admin:audit:read', 'admin:roles:manage'],
  LOANS_OFFICER: ['admin:overview:read', 'admin:loans:read'],
  FINANCE_OFFICER: ['admin:overview:read', 'admin:finance:read'],
  COMMUNICATIONS: ['admin:overview:read', 'admin:members:read', 'admin:communications:read'],
  AUDITOR: ['admin:overview:read', 'admin:members:read', 'admin:loans:read', 'admin:finance:read', 'admin:audit:read'],
  USER: [],
});

function normalizePortalRole(value) {
  const role = String(value || 'USER').trim().toUpperCase().replace(/[ -]+/g, '_');
  return ROLE_ALIASES[role] || role;
}

function hasPortalPermission(role, permission) {
  return (ROLE_PERMISSIONS[normalizePortalRole(role)] || []).includes(permission);
}

function isStaffRole(role) {
  return normalizePortalRole(role) !== 'USER' && Object.hasOwn(ROLE_PERMISSIONS, normalizePortalRole(role));
}

module.exports = { ROLE_PERMISSIONS, normalizePortalRole, hasPortalPermission, isStaffRole };
