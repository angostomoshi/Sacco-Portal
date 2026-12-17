'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { phoneMatches, emailMatches } = require('./auth-contact');

test('phone matching requires complete valid registered Kenyan numbers', () => {
  assert.equal(phoneMatches('0712345678', '+254 712 345 678'), true);
  assert.equal(phoneMatches('0712345678', ''), false);
  assert.equal(phoneMatches('123', '0712345123'), false);
  assert.equal(phoneMatches('0712345678', '0712345679'), false);
});
test('email matching requires the registered email, case-insensitively', () => {
  assert.equal(emailMatches('MEMBER@example.com', 'member@example.com'), true);
  assert.equal(emailMatches('attacker@example.com', 'member@example.com'), false);
  assert.equal(emailMatches('member@example.com', ''), false);
});
