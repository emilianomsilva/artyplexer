'use strict';

// Portable Go sidecar build: emits go-helper/dist/artyplexer-media(.exe).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'go-helper');
const outDir = path.join(helper, 'dist');
const exe = process.platform === 'win32' ? 'artyplexer-media.exe' : 'artyplexer-media';

fs.mkdirSync(outDir, { recursive: true });
execFileSync('go', ['build', '-trimpath', '-o', path.join(outDir, exe), '.'], {
  cwd: helper,
  stdio: 'inherit',
  env: { ...process.env, CGO_ENABLED: '0' },
});
