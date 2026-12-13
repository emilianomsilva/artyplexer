'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { verifyDeb, expectedDesktopLines, expectedDesktopRelPath } = require('../scripts/verify-deb');
const { SIZES } = require('../scripts/make-icon');

const hasDpkgDeb = spawnSync('dpkg-deb', ['--version'], { encoding: 'utf8' }).status === 0;
const generated512 = path.resolve(__dirname, '..', 'build', 'icons', '512x512.png');

function buildFakeDeb(t, { withDesktop = true, withIcons = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artyplexer-fake-deb-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = path.join(root, 'pkg');
  fs.mkdirSync(path.join(stage, 'DEBIAN'), { recursive: true });
  fs.writeFileSync(
    path.join(stage, 'DEBIAN', 'control'),
    'Package: artyplexer\nVersion: 0.0.0-test\nArchitecture: amd64\nMaintainer: test <test@localhost>\nDescription: fake deb for verify-deb tests\n'
  );
  if (withDesktop) {
    const desktopPath = path.join(stage, expectedDesktopRelPath());
    fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
    fs.writeFileSync(desktopPath, ['[Desktop Entry]', ...expectedDesktopLines(), ''].join('\n'));
  }
  if (withIcons) {
    const iconBytes = fs.existsSync(generated512) ? fs.readFileSync(generated512) : Buffer.from('fake-png');
    for (const size of SIZES) {
      const iconPath = path.join(stage, 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps', 'artyplexer.png');
      fs.mkdirSync(path.dirname(iconPath), { recursive: true });
      fs.writeFileSync(iconPath, iconBytes);
    }
  }
  const debPath = path.join(root, 'fake.deb');
  const run = spawnSync('dpkg-deb', ['--build', stage, debPath], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return debPath;
}

test('verifyDeb accepts a .deb with fresh .desktop and full icon set', { skip: !hasDpkgDeb && 'dpkg-deb not available' }, (t) => {
  assert.equal(verifyDeb(buildFakeDeb(t)), true);
});

test('verifyDeb rejects a .deb without the .desktop entry', { skip: !hasDpkgDeb && 'dpkg-deb not available' }, (t) => {
  assert.throws(() => verifyDeb(buildFakeDeb(t, { withDesktop: false })), /missing usr\/share\/applications\/artyplexer\.desktop/);
});

test('verifyDeb rejects a .deb without the icon set', { skip: !hasDpkgDeb && 'dpkg-deb not available' }, (t) => {
  assert.throws(() => verifyDeb(buildFakeDeb(t, { withIcons: false })), /missing icon usr\/share\/icons\/hicolor\/512x512\/apps\/artyplexer\.png/);
});
