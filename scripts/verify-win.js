'use strict';

/**
 * Verifies that a Windows `.exe` carries the app icon regenerated from
 * `assets/artyplexer.svg` (via `build/icons/*.png`, see scripts/make-icon.js):
 *
 * - the PE resource tree contains an RT_GROUP_ICON with the full size set
 *   (16/24/32/48/64/128/256) of PNG RT_ICON entries;
 * - the 256x256 entry decodes to (nearly) the same pixels as
 *   `build/icons/256x256.png`, and is far closer to it than to the previous
 *   artwork (`frontend/public/artyplexer.png`) — i.e. it is the new icon,
 *   not Electron's default or a stale one.
 *
 * Runs automatically via the electron-builder `artifactBuildCompleted` hook
 * for the NSIS `.exe` artifact (and the unpacked app `.exe` next to it), and
 * manually via `npm run verify-win [exe ...]` (no args: the unpacked app exe
 * plus any installer `.exe` in `dist/`). Pure Node (`pngjs` only), so it runs
 * the same on Linux and on the Windows CI runner.
 */
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');
const { SIZES } = require('./make-icon');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
// ICO groups cap at 256px (the 512px render in build/icons is the source the
// builder downscales from, not an ICO entry).
const ICO_SIZES = SIZES.filter((s) => s <= 256);
const NEW_MAE_MAX = 5; // mean abs difference per RGBA byte vs the new render
const OLD_MAE_MIN = 50; // must be far from the previous artwork

/** Minimal PE resource walker: Map<resourceId, Map<nameId, Buffer>> by type id. */
function parsePeResources(buf) {
  const u16 = (off) => buf.readUInt16LE(off);
  const u32 = (off) => buf.readUInt32LE(off);
  if (buf.length < 0x40 || buf.toString('ascii', 0, 2) !== 'MZ') throw new Error('not a PE file (missing MZ header)');
  const peOff = u32(0x3c);
  if (buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('not a PE file (missing PE signature)');
  const coff = peOff + 4;
  const numSections = u16(coff + 2);
  const optSize = u16(coff + 16);
  const opt = coff + 20;
  const magic = u16(opt);
  const dataDirBase = magic === 0x20b ? opt + 112 : magic === 0x10b ? opt + 96 : null;
  if (dataDirBase === null) throw new Error(`unsupported optional-header magic 0x${magic.toString(16)}`);
  const sections = [];
  const sectionsOff = opt + optSize;
  for (let i = 0; i < numSections; i++) {
    const s = sectionsOff + i * 40;
    sections.push({
      virtualSize: u32(s + 8),
      virtualAddress: u32(s + 12),
      rawSize: u32(s + 16),
      rawPointer: u32(s + 20),
    });
  }
  const rvaToOffset = (rva) => {
    for (const sec of sections) {
      const span = Math.max(sec.virtualSize, sec.rawSize);
      if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) return sec.rawPointer + (rva - sec.virtualAddress);
    }
    throw new Error(`RVA 0x${rva.toString(16)} not in any section`);
  };
  const resourceRva = u32(dataDirBase + 2 * 8);
  if (resourceRva === 0) throw new Error('PE has no resource directory');
  const resourceStart = rvaToOffset(resourceRva);

  const resources = new Map();
  const walk = (dirOffset, pathIds) => {
    const named = u16(dirOffset + 12);
    const ids = u16(dirOffset + 14);
    const total = named + ids;
    for (let i = 0; i < total; i++) {
      const entryOff = dirOffset + 16 + i * 8;
      const nameField = u32(entryOff);
      const dataField = u32(entryOff + 4);
      const id = (nameField & 0x80000000) !== 0 ? null : nameField & 0xffff;
      const targetOff = resourceStart + (dataField & 0x7fffffff);
      if ((dataField & 0x80000000) !== 0) {
        walk(targetOff, [...pathIds, id]);
      } else {
        const dataRva = u32(targetOff);
        const size = u32(targetOff + 4);
        const fileOff = rvaToOffset(dataRva);
        const [typeId, nameId] = pathIds;
        if (!resources.has(typeId)) resources.set(typeId, new Map());
        resources.get(typeId).set(nameId, buf.subarray(fileOff, fileOff + size));
      }
    }
  };
  walk(resourceStart, []);
  return resources;
}

function pngMeanAbsDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / a.data.length;
}

/** Box-downscale a decoded PNG by an integer factor (for the 512px old artwork). */
function downscaleBox(png, factor) {
  const width = Math.floor(png.width / factor);
  const height = Math.floor(png.height / factor);
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const idx = ((y * factor + dy) * png.width + (x * factor + dx)) * 4;
          r += png.data[idx]; g += png.data[idx + 1]; b += png.data[idx + 2]; a += png.data[idx + 3];
        }
      }
      const n = factor * factor;
      const oi = (y * width + x) * 4;
      out.data[oi] = r / n; out.data[oi + 1] = g / n; out.data[oi + 2] = b / n; out.data[oi + 3] = a / n;
    }
  }
  return out;
}

function verifyWinExe(exePath) {
  const resolved = path.resolve(exePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`verify-win: exe not found: ${resolved} (build it first with \`npm run dist:win\`)`);
  }
  const failures = [];
  const buf = fs.readFileSync(resolved);
  const resources = parsePeResources(buf);
  const groups = resources.get(RT_GROUP_ICON);
  const icons = resources.get(RT_ICON);
  if (!groups || groups.size === 0) {
    throw new Error(`verify-win: ${resolved} has no RT_GROUP_ICON resource (no app icon embedded)`);
  }
  if (!icons || icons.size === 0) {
    throw new Error(`verify-win: ${resolved} has no RT_ICON resources`);
  }

  const group = groups.values().next().value;
  const count = group.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 14;
    const size = group[off] === 0 ? 256 : group[off];
    entries.push({ size, id: group.readUInt16LE(off + 12) });
  }
  for (const size of ICO_SIZES) {
    if (!entries.some((e) => e.size === size)) failures.push(`icon group is missing the ${size}x${size} entry`);
  }

  const largest = entries.reduce((max, e) => (e.size > max.size ? e : max), entries[0]);
  const imageData = icons.get(largest.id);
  if (!imageData) {
    failures.push(`icon group references missing RT_ICON id ${largest.id}`);
  } else if (imageData.length < 8 || imageData.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
    failures.push(`largest icon (${largest.size}x${largest.size}) is not PNG-encoded`);
  } else {
    const embedded = PNG.sync.read(imageData);
    if (embedded.width !== largest.size || embedded.height !== largest.size) {
      failures.push(`largest icon decoded size ${embedded.width}x${embedded.height} != group size ${largest.size}x${largest.size}`);
    } else {
      const expectedPath = path.join(root, 'build', 'icons', `${largest.size}x${largest.size}.png`);
      if (fs.existsSync(expectedPath)) {
        const expected = PNG.sync.read(fs.readFileSync(expectedPath));
        const maeNew = pngMeanAbsDiff(embedded, expected);
        if (maeNew > NEW_MAE_MAX) failures.push(`embedded ${largest.size}x${largest.size} icon differs from build/icons render (MAE ${maeNew.toFixed(2)} > ${NEW_MAE_MAX}) — stale icon?`);
      }
      const oldPath = path.join(root, 'frontend', 'public', 'artyplexer.png');
      if (fs.existsSync(oldPath)) {
        const oldPng = PNG.sync.read(fs.readFileSync(oldPath));
        const factor = Math.max(1, Math.round(oldPng.width / largest.size));
        const oldScaled = oldPng.width === largest.size ? oldPng : downscaleBox(oldPng, factor);
        if (oldScaled.width === largest.size) {
          const maeOld = pngMeanAbsDiff(embedded, oldScaled);
          if (maeOld < OLD_MAE_MIN) failures.push(`embedded icon matches the previous artwork (MAE ${maeOld.toFixed(2)} < ${OLD_MAE_MIN}) — not the assets/artyplexer.svg icon`);
        }
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`verify-win: ${resolved} failed verification:\n  - ${failures.join('\n  - ')}`);
  }
  console.log(`verified ${path.basename(resolved)}: embedded icon is the assets/artyplexer.svg render (sizes ${entries.map((e) => e.size).sort((a, b) => a - b).join('/ ')})`);
  return true;
}

if (require.main === module) {
  let targets = process.argv.slice(2);
  if (targets.length === 0) {
    const exeName = `${pkg.build.win.executableName}.exe`;
    targets = [path.join(root, 'dist', 'win-unpacked', exeName)];
    const distDir = path.join(root, 'dist');
    if (fs.existsSync(distDir)) {
      for (const f of fs.readdirSync(distDir).sort()) {
        if (f.endsWith('.exe')) targets.push(path.join(distDir, f));
      }
    }
  }
  for (const target of targets) verifyWinExe(target);
}

module.exports = { verifyWinExe, parsePeResources };
