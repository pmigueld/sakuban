/**
 * Run records on disk, in `.sakuban/runs/`:
 *
 * - `<id>.json`          the Run
 * - `<id>.context.txt`   exactly what the agent was given (the compiled context, or a continuation note)
 * - `<id>.compiled.txt`  the full compiled context, for a continuation (the next one diffs against it)
 * - `<id>.stdout.jsonl`  the agent's raw standard output, kept so usage can be re-derived
 * - `<id>.stderr.log`    its standard error
 * - `<id>.events.jsonl`  normalised RunEvents
 * - `<id>.proc.json`     server-only: process id, start time and how far the output was read
 * - `<id>.exit.json`     written by the process wrapper when the agent exits
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Run, RunEvent } from '../../src/core/types.ts';
import { HttpError } from '../context.ts';

/** `20261114-061502123-k3x9q2`: UTC date, time to the millisecond, random suffix. Sorts by creation. */
export const RUN_ID_RE = /^\d{8}-\d{9}-[0-9a-z]{6}$/;

let lastStamp = '';
let sequence = 0;

export function newRunId(now = new Date()): string {
  const iso = now.toISOString(); // 2026-11-14T06:15:02.123Z
  let stamp = `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 23).replace(/[:.]/g, '')}`;
  // Two ids in the same millisecond still sort in creation order.
  if (stamp <= lastStamp) {
    sequence++;
    stamp = lastStamp;
  } else {
    sequence = 0;
    lastStamp = stamp;
  }
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  const bytes = randomBytes(5);
  let suffix = alphabet[Math.min(sequence, 35)];
  for (const byte of bytes) suffix += alphabet[byte % 36];
  return `${stamp}-${suffix}`;
}

/** Validates a run id from a request before it is used in any path. */
export function assertRunId(id: unknown): string {
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) throw new HttpError(400, 'Not a valid run id');
  return id;
}

export interface ProcInfo {
  pid: number;
  /** As reported by `ps -o lstart=`, to tell the process apart from a later one reusing its pid. */
  startTime: string | null;
  spawnedAt: string;
  /** Bytes of stdout and stderr already turned into events. */
  stdoutOffset: number;
  stderrOffset: number;
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  error?: string;
}

export interface RunPaths {
  record: string;
  context: string;
  compiled: string;
  stdout: string;
  stderr: string;
  events: string;
  proc: string;
  exit: string;
}

function writeAtomic(file: string, content: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class RunStore {
  private runs = new Map<string, Run>();
  private seqs = new Map<string, number>();

  constructor(readonly dir: string) {}

  ensureDir(): void {
    mkdirSync(this.dir, { recursive: true });
  }

  paths(id: string): RunPaths {
    assertRunId(id);
    const base = join(this.dir, id);
    return {
      record: `${base}.json`,
      context: `${base}.context.txt`,
      compiled: `${base}.compiled.txt`,
      stdout: `${base}.stdout.jsonl`,
      stderr: `${base}.stderr.log`,
      events: `${base}.events.jsonl`,
      proc: `${base}.proc.json`,
      exit: `${base}.exit.json`,
    };
  }

  /** Reads every record from disk, replacing what is in memory. */
  load(): void {
    this.runs.clear();
    this.seqs.clear();
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const match = /^(.+)\.json$/.exec(name);
      if (!match || !RUN_ID_RE.test(match[1])) continue;
      const run = readJson<Run>(join(this.dir, name));
      if (run && run.id === match[1]) this.runs.set(run.id, run);
    }
  }

  /** Newest first. */
  list(): Run[] {
    return [...this.runs.values()].sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)));
  }

  get(id: string): Run | undefined {
    return this.runs.get(id);
  }

  require(id: unknown): Run {
    const run = this.runs.get(assertRunId(id));
    if (!run) throw new HttpError(404, 'No such run');
    return run;
  }

  save(run: Run): void {
    this.ensureDir();
    writeAtomic(this.paths(run.id).record, `${JSON.stringify(run, null, 2)}\n`);
    this.runs.set(run.id, run);
  }

  writeText(id: string, kind: 'context' | 'compiled', text: string): void {
    this.ensureDir();
    writeAtomic(this.paths(id)[kind], text);
  }

  readText(id: string, kind: 'context' | 'compiled'): string | null {
    try {
      return readFileSync(this.paths(id)[kind], 'utf8');
    } catch {
      return null;
    }
  }

  /** The full compiled context a run was built from (a continuation keeps it beside its note). */
  compiledContext(id: string): string | null {
    return this.readText(id, 'compiled') ?? this.readText(id, 'context');
  }

  nextSeq(id: string): number {
    let seq = this.seqs.get(id);
    if (seq === undefined) {
      seq = this.readEvents(id).reduce((max, e) => Math.max(max, e.seq), 0);
    }
    seq++;
    this.seqs.set(id, seq);
    return seq;
  }

  appendEvents(id: string, events: RunEvent[]): void {
    if (events.length === 0) return;
    this.ensureDir();
    appendFileSync(this.paths(id).events, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  }

  readEvents(id: string): RunEvent[] {
    let text = '';
    try {
      text = readFileSync(this.paths(id).events, 'utf8');
    } catch {
      return [];
    }
    const events: RunEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line) as RunEvent);
      } catch {
        // A line cut short by a crash.
      }
    }
    return events;
  }

  readProc(id: string): ProcInfo | null {
    return readJson<ProcInfo>(this.paths(id).proc);
  }

  writeProc(id: string, proc: ProcInfo): void {
    writeAtomic(this.paths(id).proc, JSON.stringify(proc));
  }

  removeProc(id: string): void {
    rmSync(this.paths(id).proc, { force: true });
  }

  readExit(id: string): ExitInfo | null {
    return readJson<ExitInfo>(this.paths(id).exit);
  }

  hasFile(id: string, kind: keyof RunPaths): boolean {
    return existsSync(this.paths(id)[kind]);
  }

  /** Deletes the record and every file belonging to the run. */
  remove(id: string): void {
    for (const file of Object.values(this.paths(id))) rmSync(file, { force: true });
    this.runs.delete(id);
    this.seqs.delete(id);
  }

  /** Every run, for edits that touch many records (a chapter rename). */
  all(): Run[] {
    return [...this.runs.values()];
  }
}
