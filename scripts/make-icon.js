// Use the same artwork for the favicon, app bundle, and tray.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const svg = path.join(root, 'frontend', 'public', 'artyplexer.svg');
const png = path.join(root, 'frontend', 'public', 'artyplexer.png');
const out = path.join(root, 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });

function tryConvert() {
  const attempts = [
    () => execFileSync('inkscape', [svg, '--export-type=png', `--export-filename=${out}`, '--export-width=512', '--export-height=512'], { stdio: 'inherit' }),
    () => execFileSync('rsvg-convert', ['-w', '512', '-h', '512', '-o', out, svg], { stdio: 'inherit' }),
    () => execFileSync('magick', [svg, '-background', 'none', '-resize', '512x512', out], { stdio: 'inherit' }),
    () => execFileSync('convert', ['-background', 'none', '-resize', '512x512', svg, out], { stdio: 'inherit' }),
  ];
  for (const attempt of attempts) {
    try { attempt(); return true; } catch (e) { /* try next converter */ }
  }
  return false;
}

if (fs.existsSync(svg) && tryConvert()) {
  console.log('wrote', out, 'from', svg);
} else if (fs.existsSync(png)) {
  fs.copyFileSync(png, out);
  console.log('wrote', out, 'from', png);
} else {
  throw new Error('No icon source found (expected frontend/public/artyplexer.svg or .png)');
}
