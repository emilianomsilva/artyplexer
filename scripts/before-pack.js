'use strict';

// electron-builder `beforePack` hook (see "build.beforePack" in package.json).
// Regenerating here guarantees the packaged icon always comes from
// assets/artyplexer.svg, even when electron-builder is invoked directly
// (e.g. `npx electron-builder --linux deb`) instead of via `npm run dist`.
const { generateIcons } = require('./make-icon');

module.exports = async function beforePack() {
  generateIcons();
};
