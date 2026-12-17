'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createMemberAdminRouter } = require('./admin-member-routes');

async function runScenario({ role = 'ADMIN', passwordOK = true, version = '42', auditFails = false, body = {} }, check) {
  const calls = [];
  const member = { id: 1, acc_no: 'MS999', closed: false, postal_address: 'Old', street: 'Main', locality: 'Town', version };
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (auditFails && sql.includes('INSERT INTO sacco_admin.audit_log')) throw new Error('audit unavailable');
      if (sql.includes('FROM sacco_admin.staff_accounts')) return { rowCount: 1, rows: [{ member_no: 'MS1', role, password_hash: 'hash' }] };
      if (sql.includes('FROM pb_share_register')) return { rowCount: 1, rows: [member] };
      return { rowCount: 1, rows: [] };
    }, release() {},
  };
  const app = express(); app.use(express.json());
  const auth = (req, res, next) => { req.auth = { staffId: '00000000-0000-0000-0000-000000000001' }; next(); };
  const authorize = () => (req, res, next) => next();
  app.use('/members', createMemberAdminRouter({ pool: { connect: async () => client }, authenticate: auth, authorize, bcrypt: { compare: async () => passwordOK }, hasPermission: (currentRole) => currentRole === 'ADMIN' }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/members/MS999`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: '42', reason: 'Verified by office', password: 'secret', changes: { postal_address: 'New' }, ...body }) });
    await check(response, calls);
  } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('updates a permitted field and writes the audit in one transaction', async () => {
  await runScenario({}, async (response, calls) => {
    assert.equal(response.status, 200);
    const update = calls.findIndex((call) => call.sql.startsWith('UPDATE pb_share_register'));
    const audit = calls.findIndex((call) => call.sql.includes('INSERT INTO sacco_admin.audit_log'));
    assert.ok(update >= 0 && audit > update);
    assert.equal(calls.at(-1).sql, 'COMMIT');
    assert.doesNotMatch(JSON.stringify(calls[audit].params), /secret/);
  });
});

test('rolls back the register update if audit logging fails', async () => {
  await runScenario({ auditFails: true }, async (response, calls) => {
    assert.equal(response.status, 503);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
    assert.equal(calls.some((call) => call.sql === 'COMMIT'), false);
  });
});

test('closing the register account sets office metadata in the same update', async () => {
  await runScenario({ body: { changes: { closed: true } } }, async (response, calls) => {
    assert.equal(response.status, 200);
    const update = calls.find((call) => call.sql.startsWith('UPDATE pb_share_register'));
    assert.match(update.sql, /closedby/);
    assert.match(update.sql, /date_closed = now\(\)/);
    assert.match(update.sql, /creason/);
    assert.equal(update.params[1], true);
  });
});

test('rejects stale records before update', async () => {
  await runScenario({ version: '99' }, async (response, calls) => {
    assert.equal(response.status, 409);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
    assert.equal(calls.some((call) => call.sql.startsWith('UPDATE pb_share_register')), false);
  });
});

test('rejects wrong password, lost permissions, and forbidden fields', async () => {
  for (const scenario of [{ passwordOK: false }, { role: 'AUDITOR' }, { body: { changes: { id_no: '12345678' } } }]) {
    await runScenario(scenario, async (response, calls) => {
      assert.ok([400, 403].includes(response.status));
      assert.equal(calls.some((call) => call.sql.startsWith('UPDATE pb_share_register')), false);
    });
  }
});

test('allows verified register contact updates with a reason and audit', async () => {
  await runScenario({ body: { changes: { email_add: 'new@example.com', tel1: '0712345678' } } }, async (response, calls) => {
    assert.equal(response.status, 200);
    const update = calls.find(call => call.sql.startsWith('UPDATE pb_share_register'));
    assert.match(update.sql, /email_add/); assert.match(update.sql, /tel1/);
    assert.equal(calls.at(-1).sql, 'COMMIT');
    assert.ok(calls.some(call => call.sql.includes('INSERT INTO sacco_admin.audit_log')));
  });
});

test('rejects invalid contact details before writing to the database', async () => {
  for (const changes of [{ email_add: 'not-an-email' }, { tel1: 'abc' }]) {
    await runScenario({ body: { changes } }, async (response, calls) => {
      assert.equal(response.status, 400);
      assert.equal(calls.some(call => call.sql.startsWith('UPDATE pb_share_register')), false);
    });
  }
});
