'use strict';

// Port of the former go-helper/main_test.go cases, against the compiled
// TypeScript backend in electron/media-backend.js (`npm run build-main`).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { MediaBackend, sanitizeFilename, guessMime, isVideo, RETENTION_SECS } = require('../electron/media-backend');

function makeBackend(t, { now = () => Math.floor(Date.now() / 1000), downloadDir } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artyplexer-media-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const opened = [];
  const backend = new MediaBackend({
    root,
    defaultDownloadDir: () => downloadDir ?? path.join(root, 'out'),
    openFile: async (p) => { opened.push(p); },
    nowSecs: now,
  });
  return { backend, root, opened };
}

test('sanitizeFilename', () => {
  assert.equal(sanitizeFilename('vídeo.mp4'), 'vídeo.mp4');
  assert.equal(sanitizeFilename('a/b\\c:d.mp4'), 'c_d.mp4');
  assert.equal(sanitizeFilename('  . . '), 'download');
  assert.equal(sanitizeFilename(''), 'download');
});

test('guessMime and isVideo', () => {
  assert.equal(guessMime('clip.mp4'), 'video/mp4');
  assert.equal(guessMime('anim.WEBM'), 'video/webm');
  assert.equal(guessMime('foto.png'), 'image/png');
  assert.equal(guessMime('doc.pdf'), 'application/octet-stream');
  assert.equal(isVideo('video/mp4'), true);
  assert.equal(isVideo('video/webm; codecs=vp9'), true);
  assert.equal(isVideo('image/png'), false);
  assert.equal(isVideo('application/octet-stream'), false);
});

test('stage + complete + restore prunes partial dirs', async (t) => {
  const { backend, root } = makeBackend(t);
  const st = await backend.stage({ filename: 'foto.png', service: 'WA', mime: 'image/png' });
  assert.match(st.dir, /^[0-9a-f]{32}$/);
  await fs.promises.writeFile(st.path, 'photo');

  const done = await backend.complete({ dir: st.dir, filename: 'foto.png', service: 'WA', mime: 'image/png' });
  assert.equal(done.filename, 'foto.png');
  assert.equal(done.directory, st.dir);
  assert.equal(done.size, 5);
  assert.equal(done.expires_at - done.completed_at, RETENTION_SECS);

  // Partial dir without metadata must be pruned by a fresh backend.
  await fs.promises.mkdir(path.join(root, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'file'), { recursive: true });

  const backend2 = new MediaBackend({
    root,
    defaultDownloadDir: () => path.join(root, 'out'),
    openFile: async () => {},
  });
  const live = await backend2.list();
  assert.equal(live.length, 1);
  assert.equal(live[0].directory, st.dir);
  assert.equal(fs.existsSync(path.join(root, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')), false);
});

test('save: explicit target refuses without overwrite, replaces with it, empty target uniquifies', async (t) => {
  const outDirHolder = {};
  const { backend, root } = makeBackend(t, { downloadDir: outDirHolder.dir });
  const st = await backend.stage({ filename: 'rel.mp4', service: 'WA', mime: 'video/mp4' });
  await fs.promises.writeFile(st.path, 'bytes');
  await backend.complete({ dir: st.dir, filename: 'rel.mp4', service: 'WA', mime: 'video/mp4' });

  const destDir = path.join(root, 'out');
  outDirHolder.dir = destDir;
  const target = path.join(destDir, 'rel.mp4');
  const t1 = await backend.save(st.dir, target, false);
  assert.equal(t1, target);
  assert.equal(await fs.promises.readFile(t1, 'utf8'), 'bytes');

  await assert.rejects(() => backend.save(st.dir, target, false), /already exists/);

  const t3 = await backend.save(st.dir, target, true);
  assert.equal(t3, t1);

  const u1 = await backend.save(st.dir, '', false);
  const u2 = await backend.save(st.dir, '', false);
  assert.notEqual(u1, u2);
  assert.ok(u1.endsWith('rel (1).mp4'), u1);
  assert.ok(u2.endsWith('rel (2).mp4'), u2);
});

test('expired entries are pruned on restore and open/save reject', async (t) => {
  let now = 1_700_000_000;
  const { backend, root } = makeBackend(t, { now: () => now });
  const st = await backend.stage({ filename: 'clip.mp4', service: 'WA', mime: 'video/mp4' });
  await fs.promises.writeFile(st.path, 'bytes');
  await backend.complete({ dir: st.dir, filename: 'clip.mp4', service: 'WA', mime: 'video/mp4' });

  now += RETENTION_SECS + 1;
  const backend2 = new MediaBackend({
    root,
    defaultDownloadDir: () => path.join(root, 'out'),
    openFile: async () => {},
    nowSecs: () => now,
  });
  assert.deepEqual(await backend2.list(), []);
  assert.equal(fs.existsSync(path.join(root, st.dir)), false);
  await assert.rejects(() => backend2.open(st.dir), /expired/);
  await assert.rejects(() => backend2.save(st.dir, '', false), /expired/);
});

test('open delegates to the injected opener with the stored file path', async (t) => {
  const { backend, root, opened } = makeBackend(t);
  const st = await backend.stage({ filename: 'foto.png', service: 'WA', mime: 'image/png' });
  await fs.promises.writeFile(st.path, 'photo');
  await backend.complete({ dir: st.dir, filename: 'foto.png', service: 'WA', mime: 'image/png' });

  await backend.open(st.dir);
  assert.deepEqual(opened, [path.join(root, st.dir, 'file', 'foto.png')]);
});
