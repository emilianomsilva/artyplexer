'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { hashPassword, verifyPassword, isValidLockRecord, MIN_PASSWORD_LENGTH } = require('../electron/lock');

test('hash + verify round-trip, wrong password rejected', () => {
  const stored = hashPassword('hunter2!');
  assert.ok(isValidLockRecord(stored));
  assert.match(stored.salt, /^[0-9a-f]{32}$/);
  assert.match(stored.hash, /^[0-9a-f]{128}$/);
  assert.equal(verifyPassword('hunter2!', stored), true);
  assert.equal(verifyPassword('hunter3!', stored), false);
  assert.equal(verifyPassword('', stored), false);
  assert.equal(verifyPassword('hunter2!', null), false);
  assert.equal(verifyPassword('hunter2!', { salt: '', hash: '' }), false);
});

test('salts differ per password', () => {
  const a = hashPassword('same-password');
  const b = hashPassword('same-password');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.equal(verifyPassword('same-password', a), true);
  assert.equal(verifyPassword('same-password', b), true);
});

test('short passwords are refused at hash time', () => {
  assert.throws(() => hashPassword('x'.repeat(MIN_PASSWORD_LENGTH - 1)), /at least 6/);
  assert.throws(() => hashPassword(''), /at least 6/);
  assert.throws(() => hashPassword(undefined), /at least 6/);
});

test('tampered records fail verification instead of throwing', () => {
  const stored = hashPassword('correct horse battery');
  assert.equal(verifyPassword('correct horse battery', { salt: stored.salt, hash: stored.hash.slice(0, 32) }), false);
  assert.equal(verifyPassword('correct horse battery', { salt: 'zz', hash: stored.hash }), false);
  assert.equal(verifyPassword('correct horse battery', { salt: stored.salt, hash: 'not-hex!!' }), false);
  assert.equal(isValidLockRecord({ salt: 'a', hash: 'b' }), true);
  assert.equal(isValidLockRecord({ salt: '', hash: 'b' }), false);
  assert.equal(isValidLockRecord(null), false);
});
