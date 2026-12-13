/**
 * MediaBackend: Artyplexer temporary media store with 7-day retention.
 *
 * In-process replacement for the former Go sidecar (`go-helper/`), preserving
 * the on-disk layout so existing `media-downloads/` directories keep working:
 *
 *   <root>/<hex32 id>/file/<filename>   staged/completed payload
 *   <root>/<hex32 id>/download.json     {"filename","service_name","completed_at","mime"} (all strings)
 *
 * The Electron main process owns this class directly; there is no subprocess,
 * stdio protocol, or JSON request/response correlation anymore.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';

export const RETENTION_SECS = 7 * 24 * 3600;

/** Serializable form of a completed download (mirrors the former Go `Entry`). */
export interface MediaEntry {
  directory: string;
  filename: string;
  service_name: string;
  completed_at: number;
  expires_at: number;
  mime_type: string;
  is_video: boolean;
  size: number;
}

export interface StageInput {
  filename: string;
  service: string;
  mime: string;
}

export interface StageResult {
  dir: string;
  path: string;
}

export interface CompleteInput {
  dir: string;
  filename: string;
  service: string;
  mime: string;
}

export interface MediaBackendOptions {
  /** Store root, i.e. `<dataDir>/media-downloads`. */
  root: string;
  /** Resolves the destination folder for `save(dir, "", ...)`. */
  defaultDownloadDir: () => string;
  /** Opens a completed file natively. Defaults to {@link openFileNatively}. */
  openFile?: ((filePath: string) => Promise<void>) | undefined;
  /** Clock override (unix seconds) for tests. */
  nowSecs?: (() => number) | undefined;
}

/** `download.json` payload: every value is a string, as written by the Go helper. */
interface StoredMeta {
  filename: string;
  service_name: string;
  completed_at: string;
  mime: string;
}

export function sanitizeFilename(name: string): string {
  // Take the final path segment on either separator, like the Go implementation.
  const sepIndex = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const base = sepIndex >= 0 ? name.slice(sepIndex + 1) : name;
  let out = '';
  for (const ch of base) {
    const cp = ch.codePointAt(0) ?? 0;
    out += cp <= 0x1f || '<>:"|?*'.includes(ch) ? '_' : ch;
  }
  const clean = out.replace(/^[ .]+/, '').replace(/[ .]+$/, '');
  return clean === '' ? 'download' : clean;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  mkv: 'video/x-matroska',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function guessMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase().slice(1);
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function isVideo(mime: string): boolean {
  const base = (mime.split(';')[0] ?? '').trim();
  return base.toLowerCase().startsWith('video/');
}

export function isHex32(s: string): boolean {
  return /^[0-9a-fA-F]{32}$/.test(s);
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** First free `"<stem> (<n>)<ext>"` variant, or `target` itself when free. Broken symlinks count as taken. */
export async function uniqueTarget(target: string): Promise<string> {
  if (!(await pathExists(target))) return target;
  const parent = path.dirname(target);
  const base = path.basename(target);
  const ext = path.extname(base);
  let stem = base.slice(0, base.length - ext.length);
  if (stem === '' || stem === '.') stem = 'file';
  for (let i = 1; ; i++) {
    const cand = path.join(parent, ext === '' ? `${stem} (${i})` : `${stem} (${i})${ext}`);
    if (!(await pathExists(cand))) return cand;
  }
}

/** OS-default opener (equivalent to the former Go `openNative`). Electron passes `shell.openPath` instead. */
export async function openFileNatively(filePath: string): Promise<void> {
  const [prog, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', filePath]]
      : process.platform === 'darwin'
        ? ['open', [filePath]]
        : ['xdg-open', [filePath]];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(prog, args, { stdio: 'ignore', detached: true });
    child.on('error', reject);
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function parseStoredMeta(raw: unknown): StoredMeta | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const filename = rec['filename'];
  const completedAt = rec['completed_at'];
  const serviceName = rec['service_name'];
  const mime = rec['mime'];
  if (typeof filename !== 'string' || typeof completedAt !== 'string') return null;
  if (serviceName !== undefined && typeof serviceName !== 'string') return null;
  if (mime !== undefined && typeof mime !== 'string') return null;
  return {
    filename,
    service_name: serviceName ?? '',
    completed_at: completedAt,
    mime: mime ?? '',
  };
}

export class MediaBackend {
  private readonly root: string;
  private readonly defaultDownloadDir: () => string;
  private readonly openFile: (filePath: string) => Promise<void>;
  private readonly nowSecs: () => number;
  private entries = new Map<string, MediaEntry>();
  private readonly ready: Promise<void>;

  constructor(options: MediaBackendOptions) {
    this.root = options.root;
    this.defaultDownloadDir = options.defaultDownloadDir;
    this.openFile = options.openFile ?? openFileNatively;
    this.nowSecs = options.nowSecs ?? (() => Math.floor(Date.now() / 1000));
    this.ready = this.restoreEntries();
  }

  async stage(input: StageInput): Promise<StageResult> {
    await this.ready;
    let name = sanitizeFilename(input.filename);
    if (name === 'download') {
      name = input.mime.startsWith('image/') ? 'download.png' : 'download.mp4';
    }
    const id = randomBytes(16).toString('hex');
    const dir = path.join(this.root, id);
    // Synchronous on purpose: the Electron `will-download` handler must be able
    // to call `item.setSavePath()` before Chromium lets the download progress.
    // An async mkdir races instant downloads (e.g. `data:` URLs, tiny images),
    // which then finish/cancel before the save path is set.
    mkdirSync(path.join(dir, 'file'), { recursive: true });
    return { dir: id, path: path.join(dir, 'file', name) };
  }

  async complete(input: CompleteInput): Promise<MediaEntry> {
    await this.ready;
    if (!isHex32(input.dir)) throw new Error('unknown staging dir');
    const name = sanitizeFilename(input.filename);
    const d = path.join(this.root, input.dir);
    const dstat = await stat(d).catch(() => null);
    if (!dstat?.isDirectory()) throw new Error('unknown staging dir');

    // Chromium may have saved under a different name; find the (first, sorted) file.
    const names = (await readdir(path.join(d, 'file'))).sort();
    let actual = '';
    for (const candidate of names) {
      const info = await stat(path.join(d, 'file', candidate)).catch(() => null);
      if (info?.isFile()) {
        actual = candidate;
        break;
      }
    }
    if (actual === '') throw new Error('empty download');

    let mime = input.mime;
    if (mime === '' || mime === 'application/octet-stream') mime = guessMime(actual);

    if (actual !== name) {
      await rename(path.join(d, 'file', actual), path.join(d, 'file', name));
    }
    const meta: StoredMeta = {
      filename: name,
      service_name: input.service,
      completed_at: String(this.nowSecs()),
      mime,
    };
    await writeFile(path.join(d, 'download.json'), JSON.stringify(meta), {
      encoding: 'utf8',
      mode: 0o644,
    });
    const entry = await this.entryFromDir(d);
    if (!entry) throw new Error('complete failed');
    this.entries.set(input.dir, entry);
    return entry;
  }

  async list(): Promise<MediaEntry[]> {
    await this.ready;
    return [...this.entries.values()].sort((a, b) => b.completed_at - a.completed_at);
  }

  async open(dir: string): Promise<void> {
    await this.ready;
    const entry = this.entries.get(dir);
    if (!entry) throw new Error('expired');
    await this.openFile(path.join(this.root, dir, 'file', entry.filename));
  }

  /** Copies (hardlink preferred) a completed download out of the temp store; returns the destination path. */
  async save(dir: string, target: string, overwrite: boolean): Promise<string> {
    await this.ready;
    const entry = this.entries.get(dir);
    if (!entry) throw new Error('expired');
    const src = path.join(this.root, dir, 'file', entry.filename);

    let dst: string;
    if (target === '') {
      dst = await uniqueTarget(path.join(this.defaultDownloadDir(), entry.filename));
      await mkdir(path.dirname(dst), { recursive: true });
    } else {
      if (await pathExists(target)) {
        if (!overwrite) throw new Error(`already exists: ${target}`);
        const tst = await stat(target).catch(() => null);
        if (tst?.isDirectory()) throw new Error(`is a directory: ${target}`);
        await rm(target, { force: true });
      }
      const parent = path.dirname(target);
      if (parent !== '') await mkdir(parent, { recursive: true });
      dst = target;
    }

    try {
      await link(src, dst);
    } catch {
      await copyFile(src, dst);
    }
    return dst;
  }

  /** Re-scans the store, deleting expired/partial entries, and returns the live list. */
  async prune(): Promise<MediaEntry[]> {
    await this.restoreEntries();
    return this.list();
  }

  private async restoreEntries(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const restored = new Map<string, MediaEntry>();
    const dirents = await readdir(this.root, { withFileTypes: true }).catch(() => null);
    if (dirents) {
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of dirents) {
        if (!ent.isDirectory() || !isHex32(ent.name)) continue;
        const dir = path.join(this.root, ent.name);
        const entry = await this.entryFromDir(dir);
        if (entry) {
          restored.set(ent.name, entry);
        } else {
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    }
    this.entries = restored;
  }

  private async entryFromDir(dir: string): Promise<MediaEntry | null> {
    const metaRaw = await readFile(path.join(dir, 'download.json'), 'utf8').catch(() => null);
    if (metaRaw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(metaRaw) as unknown;
    } catch {
      return null;
    }
    const meta = parseStoredMeta(parsed);
    if (!meta) return null;
    if (sanitizeFilename(meta.filename) !== meta.filename) return null;

    const completedStr = meta.completed_at.trim();
    if (!/^-?\d+$/.test(completedStr)) return null;
    const completedAt = Number(completedStr);
    if (!Number.isSafeInteger(completedAt)) return null;
    if (completedAt + RETENTION_SECS <= this.nowSecs()) return null;

    const st = await stat(path.join(dir, 'file', meta.filename)).catch(() => null);
    if (!st?.isFile()) return null;

    return {
      directory: path.basename(dir),
      filename: meta.filename,
      service_name: meta.service_name,
      completed_at: completedAt,
      expires_at: completedAt + RETENTION_SECS,
      mime_type: meta.mime,
      is_video: isVideo(meta.mime),
      size: st.size,
    };
  }
}
