'use strict';

/**
 * Always (re)generates the app icon from the single source of truth,
 * `assets/artyplexer.svg`, at build/pack time:
 *
 *   build/icon.png            512x512 (window/tray icon, Windows .exe source)
 *   build/icons/<n>x<n>.png   hicolor size set for the Linux .deb/desktop entry
 *
 * There is deliberately no fallback artwork: if the source SVG is missing or
 * invalid, the build fails instead of silently shipping a stale icon. SVG
 * rasterization uses the bundled `@resvg/resvg-js` dependency, so no system
 * tools (inkscape/ImageMagick) are required on any platform.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

const root = path.resolve(__dirname, '..');
const SOURCE = path.join(root, 'assets', 'artyplexer.svg');
const BUILD_DIR = path.join(root, 'build');
const ICON_PNG = path.join(BUILD_DIR, 'icon.png');
const ICONS_DIR = path.join(BUILD_DIR, 'icons');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

function generateIcons() {
  if (!fs.existsSync(SOURCE)) {
    throw new Error(
      `App icon source not found: ${SOURCE}\n` +
        'The packaged icon is always generated from assets/artyplexer.svg; restore that file and rebuild.'
    );
  }
  const svg = fs.readFileSync(SOURCE, 'utf8');

  // Start from a clean set so stale sizes can never leak into the package.
  fs.rmSync(ICONS_DIR, { recursive: true, force: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  for (const size of SIZES) {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
    fs.writeFileSync(path.join(ICONS_DIR, `${size}x${size}.png`), png);
    if (size === 512) fs.writeFileSync(ICON_PNG, png);
  }
  console.log(`wrote ${path.relative(root, ICON_PNG)} and ${path.relative(root, ICONS_DIR)}/ from ${path.relative(root, SOURCE)}`);
  return { source: SOURCE, iconPng: ICON_PNG, iconsDir: ICONS_DIR, sizes: SIZES };
}

if (require.main === module) {
  generateIcons();
}

module.exports = { generateIcons, SOURCE, ICON_PNG, ICONS_DIR, SIZES };
