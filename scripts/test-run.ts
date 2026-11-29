import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const RUNS = 'sakuban-test-runs';
const RUN_PREFIX = 'skr-';
const LEGACY_RUN_PREFIX = 'sakuban-run-';
const AGENT_PROGRAMS = new Set(['claude', 'codex', 'opencode', 'pi']);

export type Identity = (pid: number) => string | null;

export function startOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return started === '' ? null : createHash('sha256').update(started).digest('hex').slice(0, 10);
  } catch {
    return null;
  }
}

function parseTag(tag: string): { pid: number; start: string } | null {
  const match = /^(\d+)-([0-9a-f]{10})$/.exec(tag);
  return match ? { pid: Number(match[1]), start: match[2] } : null;
}

function tagOf(pid: number, identity: Identity): string {
  return `${pid}-${identity(pid) ?? 'unknown'}`;
}

function isSame(tag: string, identity: Identity): boolean {
  const parsed = parseTag(tag);
  return parsed !== null && identity(parsed.pid) === parsed.start;
}

export function liveRuns(registry: string, identity: Identity = startOf): string[] {
  const live: string[] = [];
  for (const name of readdirSync(registry)) {
    if (isSame(name, identity)) live.push(name);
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

export function workerShare(base = tmpdir(), cores = availableParallelism(), pid = process.pid, identity: Identity = startOf): number {
  const registry = join(base, RUNS);
  mkdirSync(registry, { recursive: true });
  const mine = join(registry, tagOf(pid, identity));
  writeFileSync(mine, '');
  process.on('exit', () => rmSync(mine, { force: true }));
  return shareOf(Math.max(1, cores - 1), liveRuns(registry, identity).length);
}

export function sweepStaleRuns(base: string, identity: Identity = startOf): string[] {
  const swept: string[] = [];
  for (const name of readdirSync(base)) {
    let stale: boolean;
    if (name.startsWith(RUN_PREFIX)) {
      const tag = name.slice(RUN_PREFIX.length).split('-').slice(0, 2).join('-');
      stale = !isSame(tag, identity);
    } else if (name.startsWith(LEGACY_RUN_PREFIX)) {
      stale = identity(Number(name.slice(LEGACY_RUN_PREFIX.length).split('-')[0])) === null;
    } else {
      continue;
    }
    if (!stale) continue;
    rmSync(join(base, name), { recursive: true, force: true });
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
  const root = mkdtempSync(join(base, `${RUN_PREFIX}${tagOf(process.pid, startOf)}-`));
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
