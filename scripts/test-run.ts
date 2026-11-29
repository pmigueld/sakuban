import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const RUNS = 'sakuban-test-runs';
const RUN_PREFIX = 'sakuban-run-';
const AGENT_PROGRAMS = new Set(['claude', 'codex', 'opencode', 'pi']);

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function liveRuns(registry: string, isAlive: (pid: number) => boolean = alive): number[] {
  const pids: number[] = [];
  for (const name of readdirSync(registry)) {
    const pid = Number(name);
    if (isAlive(pid)) pids.push(pid);
    else rmSync(join(registry, name), { force: true });
  }
  return pids;
}

export function shareOf(budget: number, runs: number): number {
  return Math.max(1, Math.floor(budget / Math.max(1, runs)));
}

export function workerShare(base = tmpdir(), cores = availableParallelism(), pid = process.pid): number {
  const registry = join(base, RUNS);
  mkdirSync(registry, { recursive: true });
  const mine = join(registry, String(pid));
  writeFileSync(mine, '');
  process.on('exit', () => rmSync(mine, { force: true }));
  return shareOf(Math.max(1, cores - 1), liveRuns(registry).length);
}

export function sweepStaleRuns(base: string, isAlive: (pid: number) => boolean = alive): string[] {
  const swept: string[] = [];
  for (const name of readdirSync(base)) {
    if (!name.startsWith(RUN_PREFIX)) continue;
    const pid = Number(name.slice(RUN_PREFIX.length).split('-')[0]);
    if (isAlive(pid)) continue;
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
  const root = mkdtempSync(join(base, `${RUN_PREFIX}${process.pid}-`));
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
