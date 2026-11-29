import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';

const RUNS = 'sakuban-test-share';
const RUN_PREFIX = 'skt-';
const OLDER_RUN_PREFIXES = ['skr-', 'sakuban-run-'];
const START_FILE = '.start';
const UNKNOWN = 'unknown';
const AGENT_PROGRAMS = new Set(['claude', 'codex', 'opencode', 'pi']);
const START = /^([0-9a-f]{10}|unknown)$/;

export type Alive = (pid: number) => boolean;
export type Identity = (pid: number) => string | null;

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function startOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return started === '' ? null : createHash('sha256').update(started).digest('hex').slice(0, 10);
  } catch {
    return null;
  }
}

export function sameRun(pid: number, recorded: string | null, isAlive: Alive, identity: Identity): boolean {
  if (!isAlive(pid)) return false;
  if (recorded === null || recorded === UNKNOWN) return true;
  const now = identity(pid);
  return now === null || now === recorded;
}

function parseEntry(name: string): { pid: number; start: string } | null {
  const match = /^(\d+)-([0-9a-f]{10}|unknown)$/.exec(name);
  return match ? { pid: Number(match[1]), start: match[2] } : null;
}

export function liveRuns(registry: string, isAlive: Alive = alive, identity: Identity = startOf): string[] {
  const live: string[] = [];
  for (const name of readdirSync(registry)) {
    const entry = parseEntry(name);
    if (entry && sameRun(entry.pid, entry.start, isAlive, identity)) live.push(name);
    else rmSync(join(registry, name), { force: true });
  }
  return live;
}

export function shareOf(budget: number, runs: number): number {
  return Math.max(1, Math.floor(budget / Math.max(1, runs)));
}

export function workerCount(raw: string | undefined, share: number): number | string {
  const value = raw?.trim() ?? '';
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  if (/^[1-9]\d*%$/.test(value)) return value;
  return share;
}

export function workersFor(count: number | string, cores = availableParallelism()): number {
  if (typeof count === 'number') return count;
  return Math.max(1, Math.floor((cores * Number.parseInt(count, 10)) / 100));
}

export function workerShare(base = tmpdir(), cores = availableParallelism(), pid = process.pid, isAlive: Alive = alive, identity: Identity = startOf): number {
  const registry = join(base, RUNS);
  mkdirSync(registry, { recursive: true });
  const mine = join(registry, `${pid}-${identity(pid) ?? UNKNOWN}`);
  writeFileSync(mine, '');
  process.on('exit', () => rmSync(mine, { force: true }));
  return shareOf(Math.max(1, cores - 1), liveRuns(registry, isAlive, identity).length);
}

export function recordedStart(folder: string): string | null {
  try {
    const text = readFileSync(join(folder, START_FILE), 'utf8').trim();
    return START.test(text) ? text : null;
  } catch {
    return null;
  }
}

export function recordStart(folder: string, start: string): void {
  const partial = join(folder, `${START_FILE}.${process.pid}`);
  writeFileSync(partial, start);
  renameSync(partial, join(folder, START_FILE));
}

export function sweepStaleRuns(base: string, isAlive: Alive = alive, identity: Identity = startOf): string[] {
  const swept: string[] = [];
  for (const name of readdirSync(base)) {
    const prefix = [RUN_PREFIX, ...OLDER_RUN_PREFIXES].find((known) => name.startsWith(known));
    if (prefix === undefined) continue;
    const pid = Number(name.slice(prefix.length).split('-')[0]);
    const folder = join(base, name);
    if (sameRun(pid, prefix === RUN_PREFIX ? recordedStart(folder) : null, isAlive, identity)) continue;
    rmSync(folder, { recursive: true, force: true });
    swept.push(name);
  }
  return swept;
}

export function pathWithoutAgents(path: string, mirrors: string): string {
  return path
    .split(delimiter)
    .map((dir, index) => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return dir;
      }
      if (!entries.some((name) => AGENT_PROGRAMS.has(name))) return dir;
      const mirror = join(mirrors, String(index));
      mkdirSync(mirror, { recursive: true });
      for (const name of entries) {
        if (AGENT_PROGRAMS.has(name)) continue;
        try {
          symlinkSync(join(dir, name), join(mirror, name));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      return mirror;
    })
    .join(delimiter);
}

export const ROOT_ENV = 'SAKUBAN_TEST_ROOT';

export type TestRun = { root: string; env: Record<string, string>; remove(): void };

function runEnv(root: string, path: string): Record<string, string> {
  return { PATH: pathWithoutAgents(path, join(root, 'path')), TMPDIR: root, TMP: root, TEMP: root, [ROOT_ENV]: root };
}

export function openRun(base = tmpdir(), pid = process.pid, path = process.env.PATH ?? '', identity: Identity = startOf): TestRun {
  sweepStaleRuns(base, alive, identity);
  const root = mkdtempSync(join(base, `${RUN_PREFIX}${pid}-`));
  recordStart(root, identity(pid) ?? UNKNOWN);
  return { root, env: runEnv(root, path), remove: () => rmSync(root, { recursive: true, force: true }) };
}

export function ownRun(base = tmpdir(), pid = process.pid, path = process.env.PATH ?? '', identity: Identity = startOf): TestRun {
  const start = identity(pid) ?? UNKNOWN;
  const mine = readdirSync(base).find((name) => name.startsWith(`${RUN_PREFIX}${pid}-`) && recordedStart(join(base, name)) === start);
  if (mine === undefined) return openRun(base, pid, path, identity);
  const root = join(base, mine);
  return { root, env: runEnv(root, path), remove: () => rmSync(root, { recursive: true, force: true }) };
}

const TEST_FILE = /(^|\/)[^/]+[._](test|spec)\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/;
const NOT_TESTED = /^(node_modules|dist|src-tauri)\//;

function gitLines(root: string, args: string[]): string[] {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
}

export function discoverTests(root: string): string[] {
  return gitLines(root, ['ls-files', '--cached', '--others', '--exclude-standard'])
    .filter((file) => TEST_FILE.test(file) && !NOT_TESTED.test(file) && existsSync(join(root, file)))
    .sort();
}

export function changedFiles(root: string, ref: string): Set<string> {
  return new Set([...gitLines(root, ['diff', '--name-only', ref, '--']), ...gitLines(root, ['ls-files', '--others', '--exclude-standard'])]);
}

export function importsOf(root: string, file: string, transpiler = new Bun.Transpiler({ loader: 'tsx' })): string[] {
  const found: string[] = [];
  for (const { path } of transpiler.scanImports(readFileSync(join(root, file), 'utf8'))) {
    if (!path.startsWith('.') && !path.startsWith('@/')) continue;
    try {
      const target = relative(root, Bun.resolveSync(path.startsWith('@/') ? join(root, path.slice(2)) : path, join(root, dirname(file))));
      if (!target.startsWith('..') && !target.includes('node_modules/')) found.push(target);
    } catch {
      continue;
    }
  }
  return found;
}

export function affectedTests(root: string, tests: string[], ref: string): string[] {
  const changed = changedFiles(root, ref);
  const transpiler = new Bun.Transpiler({ loader: 'tsx' });
  const reaches = new Map<string, boolean>();
  const visit = (file: string, seen: Set<string>): boolean => {
    const known = reaches.get(file);
    if (known !== undefined) return known;
    if (changed.has(file)) return reaches.set(file, true), true;
    if (seen.has(file)) return false;
    seen.add(file);
    const result = importsOf(root, file, transpiler).some((target) => visit(target, seen));
    reaches.set(file, result);
    return result;
  };
  return tests.filter((test) => visit(test, new Set()));
}
