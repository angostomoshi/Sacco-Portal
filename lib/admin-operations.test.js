'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createOperationsRouter } = require('./admin-operations');

test('each operations page enforces its permission and uses parameterized read-only queries', async () => {
  const calls = [];
  const app = express();
  const auth = (req, res, next) => { req.role = req.get('x-role'); next(); };
  const authorize = permission => (req, res, next) => req.role === permission ? next() : res.status(403).json({ message: 'Forbidden' });
  app.use('/admin', createOperationsRouter({ pool: { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } }, authenticate: auth, authorize }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/admin`;
    for (const [path, permission] of [['/loans', 'admin:loans:read'], ['/finance/payments', 'admin:finance:read'], ['/finance/disbursements', 'admin:finance:read']]) {
      const blocked = await fetch(base + path, { headers: { 'x-role': 'admin:overview:read' } });
      assert.equal(blocked.status, 403);
      const response = await fetch(base + path + '?search=%27DROP&page=2', { headers: { 'x-role': permission } });
      assert.equal(response.status, 200);
      const last = calls.at(-1); assert.match(last.sql, /^SELECT/); assert.doesNotMatch(last.sql, /DROP/); assert.deepEqual(last.params, ["'DROP", 26, 25]);
    }
    assert.equal(calls.length, 3);
    for (const [path, permission] of [['/metrics/loans', 'admin:loans:read'], ['/metrics/finance', 'admin:finance:read']]) {
      const blocked = await fetch(base + path, { headers: { 'x-role': 'admin:overview:read' } });
      assert.equal(blocked.status, 403);
      const allowed = await fetch(base + path, { headers: { 'x-role': permission } });
      assert.equal(allowed.status, 200);
    }
    assert.equal(calls.length, 5);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
