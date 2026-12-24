'use strict';
/* Password hashing for the optional app lock (main process only).
 * scrypt + per-password salt; the plaintext password is never stored and
 * the salt/hash never leave main (they live outside AppSettings). */
const crypto = require('node:crypto');

const KEY_LEN = 64;
const MIN_PASSWORD_LENGTH = 6;

function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, KEY_LEN).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || !password) return false;
  if (!stored || typeof stored.salt !== 'string' || typeof stored.hash !== 'string') return false;
  if (!stored.salt || !stored.hash) return false;
  let candidate;
  try {
    candidate = crypto.scryptSync(password, stored.salt, KEY_LEN);
  } catch {
    return false;
  }
  const expected = Buffer.from(stored.hash, 'hex');
  // timingSafeEqual throws on length mismatch (e.g. tampered/corrupt hash).
  if (expected.length !== candidate.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function isValidLockRecord(stored) {
  return Boolean(stored && typeof stored.salt === 'string' && stored.salt
    && typeof stored.hash === 'string' && stored.hash);
}

module.exports = { hashPassword, verifyPassword, isValidLockRecord, MIN_PASSWORD_LENGTH };
