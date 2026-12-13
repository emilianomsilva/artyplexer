'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { verifyWinExe, parsePeResources } = require('../scripts/verify-win');

const unpackedExe = path.resolve(__dirname, '..', 'dist', 'win-unpacked', 'artyplexer.exe');

test('verifyWinExe rejects a missing exe', () => {
  assert.throws(() => verifyWinExe(path.join(__dirname, 'does-not-exist.exe')), /exe not found/);
});

test('parsePeResources rejects non-PE buffers', () => {
  assert.throws(() => parsePeResources(Buffer.from('not a PE file')), /MZ/);
});

// The full pixel comparison runs against a real build artifact when one is
// present (locally after `npm run dist:win` on a host with wine, and in CI via
// the artifactBuildCompleted hook + verify-win step on windows-latest).
test('verifyWinExe accepts the unpacked app exe when built', { skip: !fs.existsSync(unpackedExe) && 'dist/win-unpacked/artyplexer.exe not built' }, () => {
  assert.equal(verifyWinExe(unpackedExe), true);
});
