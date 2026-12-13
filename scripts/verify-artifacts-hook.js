'use strict';

// electron-builder `artifactBuildCompleted` hook (see
// "build.artifactBuildCompleted" in package.json). Verifies every shipped
// artifact before the build can succeed:
// - `.deb`: fresh .desktop entry + hicolor icons from assets/artyplexer.svg,
//   no Go sidecar (scripts/verify-deb.js);
// - `.exe` (NSIS installer, plus the unpacked app exe next to it): embedded
//   icon group rendered from the same SVG (scripts/verify-win.js).
const fs = require('node:fs');
const path = require('node:path');
const { verifyDeb } = require('./verify-deb');
const { verifyWinExe } = require('./verify-win');

module.exports = async function artifactBuildCompleted(event) {
  if (!event || typeof event.file !== 'string') return;
  if (event.file.endsWith('.deb')) {
    verifyDeb(event.file);
  } else if (event.file.endsWith('.exe')) {
    verifyWinExe(event.file);
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const unpackedExe = path.join(path.dirname(event.file), 'win-unpacked', `${pkg.build.win.executableName}.exe`);
    if (fs.existsSync(unpackedExe)) verifyWinExe(unpackedExe);
  }
};
