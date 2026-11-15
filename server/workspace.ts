import { randomBytes } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';
import { rewriteLinkChapters } from '../src/core/edit.ts';
import { hashText } from '../src/core/hash.ts';
import { chapterKeyOf } from '../src/core/parse.ts';
import { renamedChapterName } from '../src/core/workspace.ts';
import type { GitState, SpecFileData } from '../src/core/types.ts';
import { HttpError, type ServerContext } from './context.ts';
import { serial } from './serial.ts';

/**
 * Validates a chapter path from a request and returns it normalised.
 * Paths are relative to the spec folder, use posix separators, end in `.md` and never leave the folder.
 */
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

/** Resolves symlinks in the deepest existing part of a path, so a link cannot point a write elsewhere. */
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

/**
 * The real location of a chapter on disk. Refuses a path that, once symlinks are followed, sits
 * outside the specification folder.
 */
async function resolveInsideSpec(ctx: ServerContext, path: string): Promise<string> {
  const [specReal, target] = await Promise.all([realTarget(ctx.specPath), realTarget(join(ctx.specPath, path))]);
  const rel = relative(specReal, target);
  if (rel === '' || rel.startsWith('..') || rel.split(sep).includes('..') || posix.isAbsolute(rel)) {
    throw new HttpError(400, 'path resolves outside the specification folder');
  }
  return target;
}

/** Writes through a temporary file so a reader never sees half a chapter, keeping the file's mode. */
async function writeAtomic(target: string, content: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const mode = await stat(target).then(
    (info) => info.mode & 0o777,
    () => null
  );
  // The random part keeps two writes that start in the same millisecond in one folder apart.
  const temp = join(dirname(target), `.${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}.sakuban-tmp`);
  try {
    await writeFile(temp, content, 'utf8');
    if (mode !== null) await chmod(temp, mode);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

async function readSpecFileAt(ctx: ServerContext, path: string): Promise<SpecFileData | null> {
  try {
    const abs = join(ctx.specPath, path);
    const [content, info] = await Promise.all([readFile(abs, 'utf8'), stat(abs)]);
    return { path, content, hash: hashText(content), mtimeMs: info.mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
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
  return files.filter((f): f is SpecFileData => f !== null);
}

export function readSpecFile(ctx: ServerContext, path: string): Promise<SpecFileData | null> {
  return readSpecFileAt(ctx, safeSpecPath(path));
}

/**
 * Writes a chapter if `baseHash` still matches what is on disk (null means "create").
 * Throws a 409 carrying the current file otherwise, so the caller never overwrites newer text.
 */
export async function writeSpecFile(
  ctx: ServerContext,
  pathInput: unknown,
  content: unknown,
  baseHash: unknown
): Promise<SpecFileData> {
  const path = safeSpecPath(pathInput);
  if (typeof content !== 'string') throw new HttpError(400, 'content must be a string');
  if (baseHash !== null && typeof baseHash !== 'string') throw new HttpError(400, 'baseHash must be a string or null');

  // Containment is checked before anything is read: a conflict answer carries the current text,
  // and that must never be the text of a file a symlink points at outside the folder.
  const target = await resolveInsideSpec(ctx, path);
  const current = await readSpecFileAt(ctx, path);
  const currentHash = current ? current.hash : null;
  if (currentHash !== baseHash) {
    throw new HttpError(409, 'The chapter changed on disk', { error: 'conflict', file: current });
  }
  await writeAtomic(target, content);
  const written = await readSpecFileAt(ctx, path);
  if (!written) throw new HttpError(500, 'The chapter could not be read back after writing');
  return written;
}

export async function renameSpecFile(ctx: ServerContext, fromInput: unknown, toInput: unknown): Promise<SpecFileData> {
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

export interface RenameResult {
  file: SpecFileData;
  /** Other chapters whose links were rewritten to the new name. */
  rewritten: SpecFileData[];
  /** Chapters that changed on disk meanwhile, so their links still use the old name. */
  skipped: string[];
}

/**
 * Renames a chapter and rewrites every link that named it, in every chapter including itself, so
 * a rename never leaves a broken link behind.
 */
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
  await resolveInsideSpec(ctx, path);
  const current = await readSpecFileAt(ctx, path);
  if (!current) throw new HttpError(404, `No chapter at ${path}`);
  if (current.hash !== baseHash) {
    throw new HttpError(409, 'The chapter changed on disk', { error: 'conflict', file: current });
  }
  // Remove the entry itself: deleting a chapter that is a symlink must not delete what it points at.
  await rm(join(ctx.specPath, path));
}

export interface SpecWatcher {
  /** Rescan now and publish whatever changed. Resolves once the event has been published. */
  flush(): Promise<void>;
  close(): void;
}

/**
 * Watches the spec folder and publishes a `files` event whenever chapters change on disk, whoever
 * changed them. Changes are detected by content hash, so a touch without an edit is silent.
 */
export async function watchSpec(
  ctx: ServerContext,
  gitState: () => Promise<GitState | null>
): Promise<SpecWatcher> {
  let known = new Map<string, string>();
  for (const file of await listSpecFiles(ctx)) known.set(file.path, file.hash);

  let scanning: Promise<void> | null = null;
  let again = false;

  async function scan(): Promise<void> {
    const files = await listSpecFiles(ctx);
    const next = new Map<string, string>();
    const changed: SpecFileData[] = [];
    for (const file of files) {
      next.set(file.path, file.hash);
      if (known.get(file.path) !== file.hash) changed.push(file);
    }
    const removed = [...known.keys()].filter((path) => !next.has(path));
    known = next;
    if (changed.length > 0 || removed.length > 0) {
      ctx.bus.publish({ type: 'files', changed, removed, git: await gitState().catch(() => null) });
    }
  }

  function flush(): Promise<void> {
    if (scanning) {
      again = true;
      return scanning;
    }
    scanning = (async () => {
      try {
        do {
          again = false;
          await scan();
        } while (again);
      } finally {
        scanning = null;
      }
    })();
    return scanning;
  }

  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flush().catch((error) => console.error('[sakuban] spec scan failed:', error));
    }, 80);
  };

  let watcher: FSWatcher | null = null;
  let poll: NodeJS.Timeout | null = null;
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
  // The folder may not exist yet, or the watcher may die when it is replaced. A slow poll covers both.
  poll = setInterval(() => {
    if (!watcher) start();
    schedule();
  }, 4000);
  poll.unref();

  return {
    flush,
    close() {
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      watcher?.close();
    },
  };
}

/**
 * Runs one change to the specification folder at a time. A write checks the file's hash and then
 * replaces it; without this, two requests could both pass the check and the second would overwrite
 * the first without ever seeing it.
 */
export function specChange<T>(ctx: ServerContext, task: () => Promise<T>): Promise<T> {
  return serial(`spec:${ctx.specPath}`, task);
}
