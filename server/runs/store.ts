import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, fstatSync, openSync, readSync, statSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Run, RunEvent } from '../../src/core/types.ts';
import { HttpError } from '../context.ts';

const RUN_ID_RE = /^\d{8}-\d{9}-[0-9a-z]{6}$/;

let lastStamp = '';
let sequence = 0;

export function newRunId(now = new Date()): string {
  const iso = now.toISOString();
  let stamp = `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 23).replace(/[:.]/g, '')}`;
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

const COMMIT_RE = /^[0-9a-f]{40,64}$/;
const BRANCH_RE = /^sakuban(?:\/|-runs\/|-run-)[a-z0-9._-]+-(\d{8}-\d{9}-[0-9a-z]{6})$/;
const STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);

export function recordProblem(run: Run, worktreeDir: string): string | null {
  const isCommit = (value: unknown) => value === null || (typeof value === 'string' && COMMIT_RE.test(value));
  if (!STATUSES.has(run.status)) return 'status';
  if (typeof run.sectionRef !== 'string' || typeof run.createdAt !== 'string' || typeof run.agentId !== 'string') return 'shape';
  if (!Array.isArray(run.coveredRefs) || !Array.isArray(run.contextParts)) return 'shape';
  if (run.parentRunId !== null && (typeof run.parentRunId !== 'string' || !RUN_ID_RE.test(run.parentRunId))) return 'parentRunId';
  if (!isCommit(run.baseCommit) || !isCommit(run.startCommit)) return 'commit';
  let madeFor = run.parentRunId === null ? run.id : null;
  if (run.branch !== null) {
    const match = typeof run.branch === 'string' ? BRANCH_RE.exec(run.branch) : null;
    if (!match || (madeFor !== null && match[1] !== madeFor)) return 'branch';
    madeFor = match[1];
  }
  if (run.worktreePath !== null) {
    if (typeof run.worktreePath !== 'string') return 'worktreePath';
    const name = basename(run.worktreePath);
    if (!RUN_ID_RE.test(name) || run.worktreePath !== join(worktreeDir, name)) return 'worktreePath';
    if (madeFor !== null && name !== madeFor) return 'worktreePath';
  }
  return null;
}

function assertRunId(id: unknown): string {
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) throw new HttpError(400, 'Not a valid run id');
  return id;
}

export interface ProcInfo {
  pid: number;
  startTime: string | null;
  spawnedAt: string;
  stdoutOffset: number;
  stderrOffset: number;
}

export interface ScriptProcInfo {
  kind: 'setup' | 'check';
  pid: number;
  startTime: string | null;
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  error?: string;
  at?: string;
}

export interface RunPaths {
  record: string;
  context: string;
  compiled: string;
  stdout: string;
  stderr: string;
  events: string;
  proc: string;
  scriptProc: string;
  exit: string;
  setupLog: string;
  checkLog: string;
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

export interface RunStoreOptions {
  worktreeDir: string;
  stateDir: string;
}

function lastSequence(file: string): number | undefined {
  try {
    const fd = openSync(file, 'r');
    try {
      let end = fstatSync(fd).size;
      const parts: Buffer[] = [];
      while (end > 0) {
        const start = Math.max(0, end - 8192);
        const chunk = Buffer.alloc(end - start);
        if (readSync(fd, chunk, 0, chunk.length, start) !== chunk.length) return;
        const data = !parts.length && chunk.at(-1) === 10 ? chunk.subarray(0, -1) : chunk;
        const newline = data.lastIndexOf(10);
        parts.push(data.subarray(newline + 1));
        if (newline >= 0) break;
        end = start;
      }
      const seq = JSON.parse(Buffer.concat(parts.reverse()).toString('utf8')).seq;
      if (Number.isSafeInteger(seq) && seq >= 0) return seq;
    } finally {
      closeSync(fd);
    }
  } catch {}
}

interface CachedRecord {
  stamp: string;
  run: Run;
}

export class RunStore {
  private runs = new Map<string, Run>();
  private seqs = new Map<string, number>();
  ignored = 0;

  constructor(
    readonly dir: string,
    private readonly options: RunStoreOptions
  ) {}

  ensureDir(): void {
    mkdirSync(this.dir, { recursive: true });
    mkdirSync(this.options.stateDir, { recursive: true });
  }

  private marker(id: string): string {
    return join(this.options.stateDir, `${assertRunId(id)}.run`);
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
      proc: join(this.options.stateDir, `${id}.proc.json`),
      scriptProc: join(this.options.stateDir, `${id}.script.json`),
      exit: `${base}.exit.json`,
      setupLog: `${base}.setup.log`,
      checkLog: `${base}.check.log`,
    };
  }

  private records = new Map<string, CachedRecord>();

  load(reuse = false): void {
    const previous = this.records;
    this.records = new Map();
    this.runs.clear();
    this.seqs.clear();
    this.ignored = 0;
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const match = /^(.+)\.json$/.exec(name);
      if (!match || !RUN_ID_RE.test(match[1])) continue;
      const file = join(this.dir, name);
      const info = reuse ? statSync(file, { throwIfNoEntry: false }) : undefined;
      const stamp = info && Math.floor(Math.max(info.mtimeMs, info.ctimeMs) / 1000) < Math.floor(Date.now() / 1000)
        ? [info.ino, info.mtimeMs, info.ctimeMs, info.size].join(':')
        : undefined;
      const cached = previous.get(name);
      const run = cached && cached.stamp === stamp ? cached.run : readJson<Run>(file);
      if (!run || typeof run !== 'object' || run.id !== match[1]) continue;
      if (!existsSync(this.marker(run.id)) || recordProblem(run, this.options.worktreeDir) !== null) {
        this.ignored++;
        continue;
      }
      if (stamp) this.records.set(name, { stamp, run });
      this.runs.set(run.id, run);
    }
  }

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
    if (!this.runs.has(run.id)) writeFileSync(this.marker(run.id), '');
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

  compiledContext(id: string): string | null {
    return this.readText(id, 'compiled') ?? this.readText(id, 'context');
  }

  nextSeq(id: string): number {
    let seq = this.seqs.get(id);
    if (seq === undefined) {
      seq = lastSequence(this.paths(id).events) ?? this.readEvents(id).reduce((max, e) => Math.max(max, e.seq), 0);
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
      } catch {}
    }
    return events;
  }

  readProc(id: string): ProcInfo | null {
    return readJson<ProcInfo>(this.paths(id).proc);
  }

  writeProc(id: string, proc: ProcInfo): void {
    this.ensureDir();
    writeAtomic(this.paths(id).proc, JSON.stringify(proc));
  }

  removeProc(id: string): void {
    rmSync(this.paths(id).proc, { force: true });
  }

  readScriptProc(id: string): ScriptProcInfo | null {
    return readJson<ScriptProcInfo>(this.paths(id).scriptProc);
  }

  writeScriptProc(id: string, proc: ScriptProcInfo): void {
    this.ensureDir();
    writeAtomic(this.paths(id).scriptProc, JSON.stringify(proc));
  }

  removeScriptProc(id: string): void {
    rmSync(this.paths(id).scriptProc, { force: true });
  }

  readExit(id: string): ExitInfo | null {
    return readJson<ExitInfo>(this.paths(id).exit);
  }

  remove(id: string): void {
    for (const file of Object.values(this.paths(id))) rmSync(file, { force: true });
    rmSync(this.marker(id), { force: true });
    this.runs.delete(id);
    this.seqs.delete(id);
  }

  all(): Run[] {
    return [...this.runs.values()];
  }
}
