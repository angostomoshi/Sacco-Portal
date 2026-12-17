'use strict';

const express = require('express');

const fields = Object.freeze({ postal_address: 100, postal_code: 50, street: 15, locality: 18, email_add: 100, tel1: 40, tel2: 40 });

function createMemberAdminRouter({ pool, authenticate, authorize, bcrypt, hasPermission }) {
  const router = express.Router();
  const read = authorize('admin:members:read');
  const write = authorize('admin:members:write');
  const normalize = (value) => String(value || '').trim().toUpperCase();

  router.get('/:memberNo', authenticate, read, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, acc_no AS member_no, holders_name AS name, closed, closedby, date_closed, creason,
                postal_address, postal_code, street, locality, email_add, tel1, tel2, xmin::text AS version
         FROM pb_share_register WHERE upper(trim(acc_no)) = $1 ORDER BY id DESC LIMIT 2`,
        [normalize(req.params.memberNo)]
      );
      if (result.rowCount !== 1) return res.status(result.rowCount ? 409 : 404).json({ message: result.rowCount ? 'Multiple records use this member number. Ask the office to review them.' : 'Member record not found.' });
      return res.json({ member: result.rows[0] });
    } catch (error) {
      console.error('Unable to load member record:', error.message);
      return res.status(503).json({ message: 'The member record could not be loaded.' });
    }
  });

  router.patch('/:memberNo', authenticate, write, async (req, res) => {
    const memberNo = normalize(req.params.memberNo);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const version = String(req.body?.version || '');
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const changes = req.body?.changes;
    if (!memberNo || !/^\d+$/.test(version) || reason.length < 10 || reason.length > 100 || !password || !changes || typeof changes !== 'object' || Array.isArray(changes)) {
      return res.status(400).json({ message: 'Provide the current record, your staff password, and a reason of 10 to 100 characters.' });
    }
    const keys = Object.keys(changes);
    if (!keys.length || keys.some((key) => !Object.hasOwn(fields, key) && key !== 'closed')) return res.status(400).json({ message: 'One or more requested fields cannot be changed here.' });
    for (const key of keys) {
      if (key === 'closed') {
        if (typeof changes.closed !== 'boolean') return res.status(400).json({ message: 'Choose open or closed.' });
      } else if (typeof changes[key] !== 'string' || changes[key].trim().length > fields[key] || /[\r\n\x00-\x1f]/.test(changes[key])) {
        return res.status(400).json({ message: `Check the ${key.replace('_', ' ')} field.` });
      }
    }
    if (Object.hasOwn(changes, 'email_add') && changes.email_add.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(changes.email_add.trim())) return res.status(400).json({ message: 'Enter a valid email address.' });
    for (const key of ['tel1', 'tel2']) {
      if (Object.hasOwn(changes, key) && changes[key].trim() && !/^\+?[\d ()-]{7,40}$/.test(changes[key].trim())) return res.status(400).json({ message: 'Enter a valid phone number.' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const staff = await client.query("SELECT member_no, role, password_hash FROM sacco_admin.staff_accounts WHERE id = $1::uuid AND status = 'active' FOR SHARE", [req.auth.staffId]);
      if (staff.rowCount !== 1 || !hasPermission(staff.rows[0].role, 'admin:members:write') || !staff.rows[0].password_hash || !await bcrypt.compare(password, staff.rows[0].password_hash)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ message: 'Your staff password could not be verified.' });
      }
      const records = await client.query(
        `SELECT id, acc_no, closed, postal_address, postal_code, street, locality, email_add, tel1, tel2, xmin::text AS version
         FROM pb_share_register WHERE upper(trim(acc_no)) = $1 ORDER BY id DESC LIMIT 2 FOR UPDATE`, [memberNo]
      );
      if (records.rowCount !== 1) {
        await client.query('ROLLBACK');
        return res.status(records.rowCount ? 409 : 404).json({ message: records.rowCount ? 'Multiple records use this member number. Ask the office to review them.' : 'Member record not found.' });
      }
      const before = records.rows[0];
      if (before.version !== version) {
        await client.query('ROLLBACK');
        return res.status(409).json({ message: 'This record changed while you were editing it. Reload it and review the current details.' });
      }
      const actual = {};
      for (const key of keys) {
        const value = key === 'closed' ? changes[key] : changes[key].trim() || null;
        if (value !== (before[key] ?? null)) actual[key] = value;
      }
      if (!Object.keys(actual).length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'There are no changes to save.' }); }
      const values = [before.id];
      const updates = Object.entries(actual).map(([key, value]) => { values.push(value); return `${key} = $${values.length}`; });
      if (Object.hasOwn(actual, 'closed')) {
        values.push(actual.closed ? staff.rows[0].member_no : null, actual.closed ? reason : null);
        updates.push(`closedby = $${values.length - 1}`, `creason = $${values.length}`, `date_closed = ${actual.closed ? 'now()' : 'NULL'}`);
      }
      await client.query(`UPDATE pb_share_register SET ${updates.join(', ')} WHERE id = $1`, values);
      const auditChanges = Object.fromEntries(Object.keys(actual).map((key) => [key, { before: before[key], after: actual[key] }]));
      await client.query(
        `INSERT INTO sacco_admin.audit_log(actor_id, action, subject_member_no, details)
         VALUES ($1::uuid, 'member.register.updated', $2, $3::jsonb)`,
        [req.auth.staffId, before.acc_no, JSON.stringify({ reason, changes: auditChanges })]
      );
      await client.query('COMMIT');
      return res.json({ success: true, message: 'The member register has been updated.' });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Unable to update member record:', error.message);
      return res.status(503).json({ message: 'The member record could not be updated. No changes were saved.' });
    } finally { if (client) client.release(); }
  });
  return router;
}

module.exports = { createMemberAdminRouter };
