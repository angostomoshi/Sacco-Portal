'use strict';

const crypto = require('crypto');

function createAdminSecurity({ pool, bcrypt, secret, sendMail, issueToken, normalizeMember, normalizeRole, hasPermission }) {
  const digest = (id, purpose, otp) => crypto.createHmac('sha256', secret).update(`${id}:${purpose}:${otp}`).digest('hex');
  const invalid = 'The verification code is invalid or has expired. Please request another code.';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async function issue(staff, purpose) {
    const id = crypto.randomUUID();
    const otp = String(crypto.randomInt(1000000)).padStart(6, '0');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const active = await client.query("SELECT id FROM sacco_admin.staff_accounts WHERE id = $1::uuid AND status = 'active' FOR UPDATE", [staff.id]);
      if (active.rowCount !== 1) throw new Error('Inactive staff account');
      const recent = await client.query("SELECT count(*)::int AS count FROM sacco_admin.staff_security_challenges WHERE staff_id = $1::uuid AND created_at > now() - interval '15 minutes'", [staff.id]);
      if (recent.rows[0].count >= 3) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query('UPDATE sacco_admin.staff_security_challenges SET consumed_at = now() WHERE staff_id = $1::uuid AND purpose = $2 AND consumed_at IS NULL', [staff.id, purpose]);
      await client.query("INSERT INTO sacco_admin.staff_security_challenges (id, staff_id, purpose, otp_hash, expires_at) VALUES ($1::uuid, $2::uuid, $3, $4, now() + interval '10 minutes')", [id, staff.id, purpose, digest(id, purpose, otp)]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally { client.release(); }
    try {
      await sendMail({ to: staff.email, subject: purpose === 'login' ? 'Metro SACCO administrator sign-in code' : 'Metro SACCO administrator password reset code', text: `Your Metro SACCO administrator verification code is ${otp}. It expires in 10 minutes. Do not share this code. If you did not request it, contact your SACCO administrator.` });
    } catch (err) {
      await pool.query('UPDATE sacco_admin.staff_security_challenges SET consumed_at = now() WHERE id = $1::uuid', [id]);
      throw err;
    }
    return id;
  }

  async function authenticate(req, res) {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ message: 'Enter your staff email and password.' });
    try {
      const result = await pool.query("SELECT id, member_no, email, role, password_hash FROM sacco_admin.staff_accounts WHERE lower(trim(email)) = $1 AND status = 'active' LIMIT 2", [email]);
      const staff = result.rows.length === 1 ? result.rows[0] : null;
      if (!staff?.password_hash || !await bcrypt.compare(password, staff.password_hash) || !normalizeMember(staff.member_no) || !hasPermission(normalizeRole(staff.role), 'admin:overview:read')) return res.status(401).json({ message: 'We could not verify an administration account with those details.' });
      const challengeId = await issue(staff, 'login');
      if (!challengeId) return res.status(429).json({ message: 'Too many code requests. Please wait 15 minutes and try again.' });
      return res.json({ challengeId, message: 'A verification code has been sent to your registered staff email.' });
    } catch (err) {
      console.error('Administration sign-in code failed:', err.message);
      return res.status(503).json({ message: 'We could not send a verification code. Please try again later.' });
    }
  }

  async function requestReset(req, res) {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email || email.length > 254) return res.status(400).json({ message: 'Enter your staff email address.' });
    try {
      const result = await pool.query("SELECT id, email FROM sacco_admin.staff_accounts WHERE lower(trim(email)) = $1 AND status = 'active' LIMIT 2", [email]);
      let challengeId = crypto.randomUUID();
      if (result.rows.length === 1) challengeId = await issue(result.rows[0], 'reset') || challengeId;
      return res.json({ challengeId, message: 'If an active staff account exists, a verification code will be sent to its registered email.' });
    } catch (err) {
      console.error('Administrator password reset request failed:', err.message);
      return res.json({ challengeId: crypto.randomUUID(), message: 'If an active staff account exists, a verification code will be sent to its registered email.' });
    }
  }

  async function verify(req, res, purpose) {
    const id = String(req.body?.challengeId || '');
    const otp = String(req.body?.otp || '').trim();
    const password = String(req.body?.password || '');
    if (!uuid.test(id) || !/^\d{6}$/.test(otp)) return res.status(400).json({ message: invalid });
    if (purpose === 'reset' && (password.length < 12 || password.length > 256)) return res.status(400).json({ message: 'Choose a password between 12 and 256 characters.' });
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await client.query(`SELECT c.id, c.otp_hash, c.attempts, s.id AS staff_id, s.member_no, s.name, s.email, s.role, s.session_version
        FROM sacco_admin.staff_security_challenges c JOIN sacco_admin.staff_accounts s ON s.id = c.staff_id
        WHERE c.id = $1::uuid AND c.purpose = $2 AND c.consumed_at IS NULL AND c.expires_at > now() AND c.attempts < 5 AND s.status = 'active' FOR UPDATE OF c, s`, [id, purpose]);
      if (result.rowCount !== 1) { await client.query('ROLLBACK'); return res.status(400).json({ message: invalid }); }
      const record = result.rows[0];
      const expected = Buffer.from(record.otp_hash, 'hex');
      const actual = Buffer.from(digest(id, purpose, otp), 'hex');
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        await client.query('UPDATE sacco_admin.staff_security_challenges SET attempts = attempts + 1 WHERE id = $1::uuid', [id]);
        await client.query('COMMIT');
        return res.status(400).json({ message: invalid });
      }
      const memberNo = normalizeMember(record.member_no);
      const role = normalizeRole(record.role);
      if (purpose === 'login' && (!memberNo || !hasPermission(role, 'admin:overview:read'))) { await client.query('ROLLBACK'); return res.status(403).json({ message: 'Administration access is no longer available for this account.' }); }
      if (purpose === 'reset') {
        const hash = await bcrypt.hash(password, 12);
        await client.query('UPDATE sacco_admin.staff_accounts SET password_hash = $2, session_version = session_version + 1 WHERE id = $1::uuid', [record.staff_id, hash]);
        await client.query('UPDATE sacco_admin.staff_security_challenges SET consumed_at = now() WHERE staff_id = $1::uuid AND consumed_at IS NULL', [record.staff_id]);
      } else {
        await client.query('UPDATE sacco_admin.staff_security_challenges SET consumed_at = now() WHERE id = $1::uuid', [id]);
        await client.query('UPDATE sacco_admin.staff_accounts SET last_login_at = now() WHERE id = $1::uuid', [record.staff_id]);
      }
      await client.query("INSERT INTO sacco_admin.audit_log(actor_id, action, subject_member_no, details) VALUES ($1::uuid, $2, $3, '{}'::jsonb)", [record.staff_id, purpose === 'login' ? 'staff.login.succeeded' : 'staff.password.reset', memberNo]);
      await client.query('COMMIT');
      if (purpose === 'reset') return res.json({ success: true, message: 'Your staff password has been changed. Sign in with your new password.' });
      return res.json({ success: true, memberNo, name: record.name, email: record.email, role, proxyToken: issueToken({ memberNo, role, staffId: record.staff_id, principalType: 'staff', sessionVersion: record.session_version }) });
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Administrator verification failed:', err.message);
      return res.status(503).json({ message: 'Verification is temporarily unavailable. Please try again.' });
    } finally { if (client) client.release(); }
  }
  return { authenticate, requestReset, verifyLogin: (req, res) => verify(req, res, 'login'), confirmReset: (req, res) => verify(req, res, 'reset') };
}

module.exports = { createAdminSecurity };
