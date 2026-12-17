const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminSecurity } = require('./admin-security');

function fixture() {
  const staff = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', member_no: 'MS1109', name: 'Test', email: 'test@example.invalid', role: 'ADMIN', password_hash: 'hash', session_version: 7 };
  let challenge; let sent; let issued = 0; let claims; let resetStatement;
  const query = async (sql, args = []) => {
    if (/^SELECT id, member_no, email, role, password_hash/.test(sql)) return { rows: [staff], rowCount: 1 };
    if (/^SELECT id, email FROM/.test(sql)) return { rows: [staff], rowCount: 1 };
    if (/SELECT id FROM sacco_admin.staff_accounts/.test(sql)) return { rows: [{ id: staff.id }], rowCount: 1 };
    if (/SELECT count/.test(sql)) return { rows: [{ count: challenge ? 1 : 0 }] };
    if (/INSERT INTO sacco_admin.staff_security_challenges/.test(sql)) { challenge = { id: args[0], staff_id: staff.id, otp_hash: args[3], purpose: args[2], attempts: 0, ...staff, staff_id: staff.id }; challenge.id = args[0]; return {}; }
    if (/SELECT c.id, c.otp_hash/.test(sql)) return challenge && !challenge.consumed && challenge.attempts < 5 && args[0] === challenge.id && args[1] === challenge.purpose ? { rows: [challenge], rowCount: 1 } : { rows: [], rowCount: 0 };
    if (/SET password_hash =/.test(sql)) resetStatement = sql;
    if (/SET attempts = attempts \+ 1/.test(sql)) { challenge.attempts++; return {}; }
    if (/SET consumed_at = now\(\)/.test(sql) && challenge) challenge.consumed = true;
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const api = createAdminSecurity({ pool, bcrypt: { compare: async p => p === 'correct', hash: async () => 'newhash' }, secret: 'test-key', sendMail: async mail => { sent = mail; }, issueToken: payload => { claims = payload; issued++; return 'token'; }, normalizeMember: x => x, normalizeRole: x => x, hasPermission: () => true });
  const res = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(data) { this.body = data; return this; } });
  return { api, res, get sent() { return sent; }, get issued() { return issued; }, get claims() { return claims; }, get resetStatement() { return resetStatement; } };
}

test('a password does not create a session; only the valid email code does, once', async () => {
  const f = fixture(); const first = f.res();
  await f.api.authenticate({ body: { email: 'test@example.invalid', password: 'correct' } }, first);
  assert.ok(first.body.challengeId); assert.equal(first.body.proxyToken, undefined); assert.equal(f.issued, 0);
  const otp = f.sent.text.match(/code is (\d{6})/)[1];
  const wrong = f.res(); await f.api.verifyLogin({ body: { challengeId: first.body.challengeId, otp: otp === '000000' ? '000001' : '000000' } }, wrong);
  assert.equal(wrong.statusCode, 400); assert.equal(f.issued, 0);
  const good = f.res(); await f.api.verifyLogin({ body: { challengeId: first.body.challengeId, otp } }, good);
  assert.equal(good.body.proxyToken, 'token'); assert.equal(f.issued, 1); assert.equal(f.claims.sessionVersion, 7);
  const replay = f.res(); await f.api.verifyLogin({ body: { challengeId: first.body.challengeId, otp } }, replay);
  assert.equal(replay.statusCode, 400); assert.equal(f.issued, 1);
});

test('password reset needs the verification code and enforces minimum password length', async () => {
  const f = fixture(); const request = f.res();
  await f.api.requestReset({ body: { email: 'test@example.invalid' } }, request);
  const otp = f.sent.text.match(/code is (\d{6})/)[1];
  const short = f.res(); await f.api.confirmReset({ body: { challengeId: request.body.challengeId, otp, password: 'short' } }, short);
  assert.equal(short.statusCode, 400);
  const good = f.res(); await f.api.confirmReset({ body: { challengeId: request.body.challengeId, otp, password: 'long-password-123' } }, good);
  assert.equal(good.body.success, true); assert.equal(f.issued, 0); assert.match(f.resetStatement, /session_version = session_version \+ 1/);
});
