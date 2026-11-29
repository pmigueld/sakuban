import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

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
        if (!AGENT_PROGRAMS.has(name)) symlinkSync(join(dir, name), join(mirror, name));
      }
      return mirror;
    })
    .join(delimiter);
}

export default function setup(): () => void {
  const base = tmpdir();
  const before = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP, PATH: process.env.PATH };
  sweepStaleRuns(base);
  const root = mkdtempSync(join(base, `${RUN_PREFIX}${process.pid}-`));
  recordStart(root, startOf(process.pid) ?? UNKNOWN);
  process.env.PATH = pathWithoutAgents(process.env.PATH ?? '', join(root, 'path'));
  process.env.TMPDIR = root;
  process.env.TMP = root;
  process.env.TEMP = root;
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  };
}
