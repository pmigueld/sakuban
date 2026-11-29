import { randomBytes } from 'node:crypto';
import { mkdirSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { chmod, link, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';
import { rewriteLinkChapters } from '../src/core/edit.ts';
import { hashText } from '../src/core/hash.ts';
import { chapterKeyOf } from '../src/core/parse.ts';
import { buildWorkspace, renamedChapterName, type SpecWorkspace } from '../src/core/workspace.ts';
import type { RepositoryState, SpecFileData } from '../src/core/types.ts';
import { HttpError, type ServerContext } from './context.ts';
import { repositoryMark, worktreeStatus, type RepoInfo } from './git.ts';
import { enqueueIncoming, incomingMark, WHILE_SAVING } from './incoming/queue.ts';
import { serial } from './serial.ts';

export function safeSpecPath(input: unknown): string {
  if (typeof input !== 'string' || input.trim() === '') throw new HttpError(400, 'path is required');
  const raw = input.replace(/\\/g, '/');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\0')) {
    throw new HttpError(400, 'path must be relative to the specification folder');
  }
  const normal = posix.normalize(raw);
  const segments = normal.split('/');
  if (segments.some((s) => s === '..' || s === '' || s.startsWith('.'))) {
    throw new HttpError(400, 'path may not leave the specification folder or name hidden files');
  }
  if (!/\.md$/i.test(normal)) throw new HttpError(400, 'chapters must be .md files');
  return normal;
}

async function realTarget(abs: string): Promise<string> {
  let existing = abs;
  const missing: string[] = [];
  for (;;) {
    try {
      return join(await realpath(existing), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(existing);
      if (parent === existing) return abs;
      missing.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ''));
      existing = parent;
    }
  }
}

export async function resolveInsideSpec(ctx: ServerContext, path: string): Promise<string> {
  const [specReal, target] = await Promise.all([realTarget(ctx.specPath), realTarget(join(ctx.specPath, path))]);
  const rel = relative(specReal, target);
  if (rel === '' || rel.startsWith('..') || rel.split(sep).includes('..') || posix.isAbsolute(rel)) {
    throw new HttpError(400, 'path resolves outside the specification folder');
  }
  return target;
}

async function writeTemp(target: string, content: string): Promise<string> {
  await mkdir(dirname(target), { recursive: true });
  const mode = await stat(target).then(
    (info) => info.mode & 0o777,
    () => null
  );
  const temp = join(dirname(target), `.${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}.sakuban-tmp`);
  try {
    await writeFile(temp, content, 'utf8');
    if (mode !== null) await chmod(temp, mode);
    return temp;
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

type Hold = { kind: 'held'; path: string; ino: number } | { kind: 'absent' } | { kind: 'unheld' };

async function holdChapter(target: string): Promise<Hold> {
  const path = join(dirname(target), `.${process.pid}-${randomBytes(6).toString('hex')}.sakuban-held`);
  try {
    await link(target, path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unheld' };
  }
  try {
    return { kind: 'held', path, ino: (await stat(path)).ino };
  } catch {
    await rm(path, { force: true });
    return { kind: 'unheld' };
  }
}

interface OutsideWrite {
  text: string | null;
}

async function readOrGone(target: string, current: SpecFileData | null): Promise<OutsideWrite | null> {
  let text: string;
  try {
    text = await readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return current === null ? null : { text: null };
  }
  return { text };
}

async function outsideSince(hold: Hold, target: string, current: SpecFileData | null): Promise<OutsideWrite | null> {
  if (hold.kind === 'unheld') {
    let text: string;
    try {
      text = await readFile(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return current === null ? null : { text: null };
    }
    return current === null || hashText(text) !== current.hash ? { text } : null;
  }
  const before = await stat(target).then(
    (info) => info,
    () => null
  );
  if (hold.kind === 'absent') {
    if (before === null) return current === null ? null : { text: null };
    return readOrGone(target, current);
  }
  if (before === null) return current === null ? null : { text: null };
  if (before.ino !== hold.ino) return readOrGone(target, current);
  return null;
}

async function heldOutside(hold: Hold, current: SpecFileData | null): Promise<OutsideWrite | null> {
  if (hold.kind !== 'held') return null;
  const text = await readFile(hold.path, 'utf8').catch(() => null);
  if (text === null) return null;
  if (current === null) return { text };
  return hashText(text) === current.hash ? null : { text };
}

function rescueOutside(ctx: ServerContext, text: string | null): string | null {
  if (text === null) return null;
  const file = join(ctx.stateDir, `incoming-lost-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.md`);
  try {
    mkdirSync(ctx.stateDir, { recursive: true });
    writeFileSync(file, text);
    return file;
  } catch {
    return null;
  }
}

function queueOutside(ctx: ServerContext, path: string, current: SpecFileData | null, outside: OutsideWrite): void {
  const base = current?.content ?? null;
  if (outside.text === base) return;
  try {
    enqueueIncoming(ctx, { path, base, proposed: outside.text, who: WHILE_SAVING, rescue: true });
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : String(error);
    const rescuedPath = rescueOutside(ctx, outside.text);
    console.error(`[sakuban] an outside write to ${path} could not be queued: ${reason}`);
    ctx.bus.publish({ type: 'incoming-lost', path, reason, rescuedPath });
  }
}

async function replaceChapter(
  ctx: ServerContext,
  path: string,
  target: string,
  temp: string,
  current: SpecFileData | null
): Promise<void> {
  const hold = await holdChapter(target);
  let outside: OutsideWrite | null = null;
  try {
    outside = await outsideSince(hold, target, current);
    await rename(temp, target);
    outside ??= await heldOutside(hold, current);
  } finally {
    if (hold.kind === 'held') await rm(hold.path, { force: true });
  }
  if (outside !== null) queueOutside(ctx, path, current, outside);
}

interface CachedFile {
  content: string;
  hash: string;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  observedAt: number;
}

const SAFE_TICK_MS = 1000;
const fileCache = new WeakMap<ServerContext, Map<string, CachedFile>>();

function filesOf(ctx: ServerContext): Map<string, CachedFile> {
  let files = fileCache.get(ctx);
  if (!files) {
    files = new Map();
    fileCache.set(ctx, files);
  }
  return files;
}

async function readSpecFileAt(ctx: ServerContext, path: string, fresh = false): Promise<SpecFileData | null> {
  try {
    const abs = join(ctx.specPath, path);
    const info = await stat(abs);
    const cached = filesOf(ctx).get(path);
    if (
      !fresh &&
      cached &&
      cached.ino === info.ino &&
      cached.mtimeMs === info.mtimeMs &&
      cached.ctimeMs === info.ctimeMs &&
      cached.size === info.size &&
      Math.floor(Math.max(cached.mtimeMs, cached.ctimeMs) / SAFE_TICK_MS) < Math.floor(cached.observedAt / SAFE_TICK_MS)
    ) {
      return { path, content: cached.content, hash: cached.hash, mtimeMs: info.mtimeMs };
    }
    const observedAt = Date.now();
    const content = await readFile(abs, 'utf8');
    const hash = hashText(content);
    filesOf(ctx).set(path, { content, hash, ino: info.ino, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, size: info.size, observedAt });
    return { path, content, hash, mtimeMs: info.mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      filesOf(ctx).delete(path);
      return null;
    }
    throw error;
  }
}

const lastWorkspace = new WeakMap<ServerContext, SpecWorkspace>();

export function workspaceOf(ctx: ServerContext, files: SpecFileData[]): SpecWorkspace {
  const workspace = buildWorkspace(files, lastWorkspace.get(ctx));
  lastWorkspace.set(ctx, workspace);
  return workspace;
}

export async function listSpecFiles(ctx: ServerContext): Promise<SpecFileData[]> {
  const found: string[] = [];
  async function walk(rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(join(ctx.specPath, rel), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) found.push(child);
    }
  }
  await walk('');
  const files = await Promise.all(found.map((path) => readSpecFileAt(ctx, path)));
  const present = new Set(found);
  for (const path of filesOf(ctx).keys()) if (!present.has(path)) filesOf(ctx).delete(path);
  return files.filter((f): f is SpecFileData => f !== null);
}

export async function readSpecFile(ctx: ServerContext, path: string): Promise<SpecFileData | null> {
  return readSpecFileAt(ctx, safeSpecPath(path));
}

export async function writeSpecFile(
  ctx: ServerContext,
  pathInput: unknown,
  content: unknown,
  baseHash: unknown
): Promise<SpecFileData> {
  const path = safeSpecPath(pathInput);
  if (typeof content !== 'string') throw new HttpError(400, 'content must be a string');
  if (baseHash !== null && typeof baseHash !== 'string') throw new HttpError(400, 'baseHash must be a string or null');

  const target = await resolveInsideSpec(ctx, path);
  const current = await readSpecFileAt(ctx, path, true);
  const currentHash = current ? current.hash : null;
  if (currentHash !== baseHash) {
    throw new HttpError(409, 'The chapter changed on disk', { error: 'conflict', file: current });
  }
  const temp = await writeTemp(target, content);
  try {
    await replaceChapter(ctx, path, target, temp, current);
  } finally {
    await rm(temp, { force: true });
  }
  const written = await readSpecFileAt(ctx, path);
  if (!written) throw new HttpError(500, 'The chapter could not be read back after writing');
  return written;
}

async function renameSpecFile(ctx: ServerContext, fromInput: unknown, toInput: unknown): Promise<SpecFileData> {
  const from = safeSpecPath(fromInput);
  const to = safeSpecPath(toInput);
  if (from === to) throw new HttpError(400, 'The new name is the same as the old one');
  const [source, target] = await Promise.all([resolveInsideSpec(ctx, from), resolveInsideSpec(ctx, to)]);
  if (!(await readSpecFileAt(ctx, from))) throw new HttpError(404, `No chapter at ${from}`);
  if (await readSpecFileAt(ctx, to)) throw new HttpError(409, `A chapter already exists at ${to}`);
  await mkdir(dirname(target), { recursive: true });
  await rename(source, target);
  const moved = await readSpecFileAt(ctx, to);
  if (!moved) throw new HttpError(500, 'The chapter could not be read back after renaming');
  return moved;
}

interface RenameResult {
  file: SpecFileData;
  rewritten: SpecFileData[];
  skipped: string[];
}

export async function renameChapter(ctx: ServerContext, fromInput: unknown, toInput: unknown): Promise<RenameResult> {
  const before = await listSpecFiles(ctx);
  let file = await renameSpecFile(ctx, fromInput, toInput);
  const from = safeSpecPath(fromInput);
  const fromKey = chapterKeyOf(from);
  const toKey = chapterKeyOf(file.path);
  const result: RenameResult = { file, rewritten: [], skipped: [] };
  if (fromKey === toKey) return result;

  const keys = before.map((f) => chapterKeyOf(f.path));
  for (const chapter of before) {
    const path = chapter.path === from ? file.path : chapter.path;
    const content = rewriteLinkChapters(chapter.content, (name) => renamedChapterName(keys, name, fromKey, toKey));
    if (content === chapter.content) continue;
    try {
      const written = await writeSpecFile(ctx, path, content, chapter.hash);
      if (path === file.path) file = written;
      else result.rewritten.push(written);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 409) throw error;
      result.skipped.push(path);
    }
  }
  result.file = file;
  return result;
}

export async function deleteSpecFile(ctx: ServerContext, pathInput: unknown, baseHash: unknown): Promise<void> {
  const path = safeSpecPath(pathInput);
  const target = await resolveInsideSpec(ctx, path);
  const current = await readSpecFileAt(ctx, path, true);
  if (!current) throw new HttpError(404, `No chapter at ${path}`);
  if (current.hash !== baseHash) {
    throw new HttpError(409, 'The chapter changed on disk', { error: 'conflict', file: current });
  }
  const hold = await holdChapter(target);
  let outside: OutsideWrite | null = null;
  try {
    outside = await outsideSince(hold, target, current);
    await rm(target, { force: true });
    outside ??= await heldOutside(hold, current);
  } finally {
    if (hold.kind === 'held') await rm(hold.path, { force: true });
  }
  if (outside !== null && outside.text !== null) queueOutside(ctx, path, current, outside);
}

type WorkspaceContents = RepositoryState & { files: SpecFileData[] };

type ScanMode = 'tick' | 'flush' | 'open';

const MODE_RANK: Record<ScanMode, number> = { tick: 0, flush: 1, open: 2 };

export interface SpecWatcher {
  open(): Promise<WorkspaceContents>;
  flush(): Promise<WorkspaceContents>;
  tick(): Promise<void>;
  close(): void;
}

export async function watchSpec(ctx: ServerContext): Promise<SpecWatcher> {
  let known = new Map<string, string>();
  for (const file of await listSpecFiles(ctx)) known.set(file.path, file.hash);
  let incomingSeen = incomingMark(ctx);
  let seen: { state: RepositoryState; repo: RepoInfo | null; revision: string; mark: string } | null = null;
  let running: Promise<WorkspaceContents> | null = null;
  let queued: { mode: ScanMode; result: Promise<WorkspaceContents> } | null = null;

  async function scan(mode: ScanMode): Promise<WorkspaceContents> {
    const incoming = incomingMark(ctx);
    if (incoming !== incomingSeen) {
      incomingSeen = incoming;
      ctx.bus.publish({ type: 'incoming' });
    }
    const files = await listSpecFiles(ctx);
    const next = new Map<string, string>();
    const changed: SpecFileData[] = [];
    for (const file of files) {
      next.set(file.path, file.hash);
      if (known.get(file.path) !== file.hash) changed.push(file);
    }
    const removed = [...known.keys()].filter((path) => !next.has(path));
    known = next;
    const filesChanged = changed.length > 0 || removed.length > 0;

    if (mode === 'tick' && !seen) {
      if (filesChanged) ctx.bus.publish({ type: 'files', changed, removed, git: (await worktreeStatus(ctx)).git });
      return { files, git: null, runs: { available: false, reason: null } };
    }
    if (mode === 'tick' && seen && !filesChanged && (await repositoryMark(ctx.root, seen.repo)) === seen.mark) {
      return { files, ...seen.state };
    }

    const now = await worktreeStatus(ctx);
    const state = {
      git: now.git,
      runs: await ctx.runsAvailability(now.repo, { passive: mode === 'tick' || (mode === 'flush' && seen !== null) }),
    };
    const revision = JSON.stringify(state);
    if (filesChanged) ctx.bus.publish({ type: 'files', changed, removed, ...state });
    else if (seen && revision !== seen.revision) ctx.bus.publish({ type: 'git', ...state });
    seen = { state, repo: now.repo, revision, mark: await repositoryMark(ctx.root, now.repo) };
    return { files, ...state };
  }

  function begin(mode: ScanMode): Promise<WorkspaceContents> {
    const current = scan(mode).finally(() => {
      if (running === current) running = null;
    });
    running = current;
    return current;
  }

  function request(mode: ScanMode): Promise<WorkspaceContents> {
    if (queued) {
      if (MODE_RANK[mode] > MODE_RANK[queued.mode]) queued.mode = mode;
      return queued.result;
    }
    if (!running) return begin(mode);
    const waiting = { mode, result: Promise.resolve() as unknown as Promise<WorkspaceContents> };
    waiting.result = running
      .catch(() => undefined)
      .then(() => {
        queued = null;
        return begin(waiting.mode);
      });
    queued = waiting;
    return waiting.result;
  }

  const open = () => request('open');
  const flush = () => request('flush');
  const tick = () => request('tick').then(() => undefined);

  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      tick().catch((error) => console.error('[sakuban] spec scan failed:', error));
    }, 80);
  };

  let watcher: FSWatcher | null = null;
  const start = () => {
    try {
      watcher = watch(ctx.specPath, { recursive: true }, schedule);
      watcher.on('error', () => {
        watcher?.close();
        watcher = null;
      });
    } catch {
      watcher = null;
    }
  };
  start();
  const poll = setInterval(() => {
    if (!watcher) start();
    schedule();
  }, 4000);
  poll.unref();

  return {
    open,
    flush,
    tick,
    close() {
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      watcher?.close();
    },
  };
}

export function specChange<T>(ctx: ServerContext, task: () => Promise<T>): Promise<T> {
  return serial(`spec:${ctx.specPath}`, task);
}
