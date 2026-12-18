import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { createActor, fromCallback } from 'xstate';
import { compileContext, contextDrift } from '../../src/core/context.ts';
import { hashText } from '../../src/core/hash.ts';
import { chapterKeyOf } from '../../src/core/parse.ts';
import type { ProposalFile } from '../../src/core/proposals.ts';
import type {
  FileChange,
  Run,
  RunDiff,
  RunEnding,
  RunEndReason,
  RunEvent,
  RunIsolation,
  RunOutcome,
  RunScope,
  RunStatus,
  RunTarget,
  RunsAvailability,
  ScriptResult,
  SpecFileData,
  WorktreeInfo,
} from '../../src/core/types.ts';
import { emptyUsage } from '../../src/core/types.ts';
import { resolveStoredRef } from '../../src/core/workspace.ts';
import {
  agentEnv,
  agentSpecs,
  buildLaunch,
  getAgent,
  validateEffort,
  validateModel,
  type AgentAdapter,
  type ParserKind,
} from '../agents.ts';
import { HttpError, ensureDataDir, type ServerContext } from '../context.ts';
import {
  SAKUBAN_COMMIT_CONFIG,
  commitIdentityEnv,
  existingRefs,
  git,
  gitOk,
  gitRetry,
  headTreeAndBranch,
  readBlobs,
  repoInfo,
  repositoryPaths,
  specRepoPath,
  withRepoLock,
  type RepoInfo,
  type RepoPaths,
} from '../git.ts';
import { buildContinuationNote, buildResumeNote, unfinishedReason } from './continuation.ts';
import {
  holdsSlot,
  isFollowed,
  quietClock,
  runLifecycle,
  type Lifecycle,
  type LifecycleContext,
  type LifecycleEvent,
  type LifecycleInput,
  type ScriptCommand,
  type ScriptInput,
  type StopReason,
  type Unstarted,
} from './lifecycle.ts';
import { createParser, type AgentParser, type ParsedEvent } from './parsers.ts';
import { groupAlive, signalGroup } from './process-group.ts';
import { workspaceOf } from '../workspace.ts';
import { collectPlace, leftoversMessage, makePlace, placeExists, placeName, preparePlace, removePlace, stopPlace, type PlaceLaunch } from './places.ts';

export interface PlaceOps {
  makePlace: typeof makePlace;
  preparePlace: typeof preparePlace;
  collectPlace: typeof collectPlace;
  placeExists: typeof placeExists;
  removePlace: typeof removePlace;
  stopPlace: typeof stopPlace;
}

const REAL_PLACES: PlaceOps = { makePlace, preparePlace, collectPlace, placeExists, removePlace, stopPlace };
import { startScript, type ScriptHandle } from './scripts.ts';
import { RunStore, newRunId, type ExitInfo } from './store.ts';

const WRAPPER = resolve(import.meta.dirname, 'wrapper.mjs');
const STDERR_EVENT_LIMIT = 400;
export const READ_ONLY_REASON =
  'This copy of Sakuban shows runs but does not start or change them. Agents run from the desktop app, or from a server started with --runs.';
const SESSION_ID_RE = /^[A-Za-z0-9_][\w.:-]{0,199}$/;

export interface EngineOptions {
  pollMs?: number;
  killGraceMs?: number;
  wrapper?: string[];
  places?: Partial<PlaceOps>;
}

interface Active {
  id: string;
  parser: AgentParser;
  pid: number;
  startTime: string | null;
  child: ChildProcess | null;
  exited: ExitInfo | null;
  stdoutOffset: number;
  stderrOffset: number;
  stdoutRest: LineBuffer;
  stderrRest: LineBuffer;
  stderrEvents: number;
  deadline: number;
  identityCheckedAt: number;
  lastSaved: number;
}

interface Life {
  actor: Lifecycle;
  ended: Promise<void>;
}

class LaunchRefused extends Error {}

function pause(ms: number): { done: Promise<void>; cancel: () => void } {
  let timer: NodeJS.Timeout;
  const done = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  return { done, cancel: () => clearTimeout(timer) };
}

const isActive = (run: Pick<Run, 'status'>) => run.status === 'queued' || run.status === 'running';

export function processStartTime(pid: number, fixedWording = true): string | null {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: fixedWording ? { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' } : process.env,
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

export function processAlive(pid: number, startTime: string | null): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (startTime) {
    const now = processStartTime(pid);
    if (now !== null && now !== startTime && processStartTime(pid, false) !== startTime) return false;
  }
  return true;
}

function readFrom(file: string, offset: number, limit = Infinity): Buffer {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return Buffer.alloc(0);
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= offset) return Buffer.alloc(0);
    const buffer = Buffer.alloc(Math.min(size - offset, limit));
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, offset + read);
      if (n === 0) break;
      read += n;
    }
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

const DRAIN_LIMIT = 4 * 1024 * 1024;

export class LineBuffer {
  private parts: Buffer[] = [];
  length = 0;

  finish(): string {
    const text = Buffer.concat(this.parts, this.length).toString('utf8');
    this.parts = [];
    this.length = 0;
    return text;
  }

  push(chunk: Buffer): { lines: string[]; consumed: number } {
    const lines: string[] = [];
    const available = this.length + chunk.length;
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      const piece = chunk.subarray(start, end);
      if (this.length) {
        this.parts.push(piece);
        this.length += piece.length;
        lines.push(this.finish().replace(/\r$/, ''));
      } else {
        lines.push(piece.toString('utf8').replace(/\r$/, ''));
      }
      start = end + 1;
    }
    if (start < chunk.length) {
      this.parts.push(Buffer.from(chunk.subarray(start)));
      this.length += chunk.length - start;
    }
    return { lines, consumed: available - this.length };
  }
}

function replayLines(file: string, end: number | null, onLine: (line: string) => void): number {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return 0;
  }
  try {
    const limit = Math.min(end ?? Infinity, fstatSync(fd).size);
    const chunk = Buffer.alloc(1 << 20);
    const rest = new LineBuffer();
    let offset = 0;
    while (offset < limit) {
      const n = readSync(fd, chunk, 0, Math.min(chunk.length, limit - offset), offset);
      if (n === 0) break;
      offset += n;
      const split = rest.push(chunk.subarray(0, n));
      for (const line of split.lines) onLine(line);
    }
    if (rest.length > 0) onLine(rest.finish().replace(/\r$/, ''));
    return offset;
  } finally {
    closeSync(fd);
  }
}

function lastLines(file: string, count: number): string {
  if (!existsSync(file)) return '';
  const size = fstatSize(file);
  return readFrom(file, Math.max(0, size - 8192)).toString('utf8').trim().split('\n').slice(-count).join('\n');
}

function now(): string {
  return new Date().toISOString();
}

export function branchNameFor(namespace: string, sectionId: string, runId: string): string {
  const slug =
    sectionId
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[-.]+|[-.]+$/g, '')
      .replace(/\.lock$/, '')
      .slice(0, 40)
      .replace(/[-.]+$/, '') || 'section';
  return `${namespace}${slug}-${runId}`;
}

function modifiedAt(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function seconds(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
}

function describeScript(label: string, result: ScriptResult): string {
  const took = result.finishedAt ? ` in ${seconds(Date.parse(result.finishedAt) - Date.parse(result.startedAt))}` : '';
  if (result.passed) return `${label} passed${took}`;
  if (result.error) return `${label} failed: ${result.error}`;
  return `${label} failed${took}: it exited with ${result.signal ? `signal ${result.signal}` : `code ${result.exitCode}`}`;
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M'];

export async function diffFiles(cwd: string, base: string, head: string | null, pathspecs: string[]): Promise<FileChange[]> {
  const range = head ? [base, head] : [base];
  const out = await gitOk(cwd, ['diff', ...DIFF_FLAGS, '--raw', '-z', '--numstat', '-z', ...range, '--', ...pathspecs]);
  const tokens = out.split('\0');
  const changes: Array<{ code: string; path: string; oldPath?: string }> = [];
  let index = 0;
  const raw = /^:\d+ \d+ [0-9a-f]+ [0-9a-f]+ ([A-Z][0-9]*)$/;
  while (index < tokens.length && tokens[index].startsWith(':')) {
    const match = raw.exec(tokens[index++]);
    const first = tokens[index++];
    if (!match || first === undefined) break;
    const code = match[1];
    if (code.startsWith('R') || code.startsWith('C')) {
      const second = tokens[index++];
      if (second === undefined) break;
      changes.push({ code, oldPath: first, path: second });
    } else {
      changes.push({ code, path: first });
    }
  }

  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const counted = /^(\d+|-)\t(\d+|-)\t(.*)$/s;
  for (;;) {
    const token = tokens[index];
    if (token === undefined) break;
    const match = counted.exec(token);
    if (!match) break;
    index += 1;
    let path = match[3];
    if (path === '') {
      index += 1;
      path = tokens[index++] ?? '';
    }
    const binary = match[1] === '-' && match[2] === '-';
    counts.set(path, { added: binary ? 0 : Number(match[1]) || 0, removed: binary ? 0 : Number(match[2]) || 0, binary });
  }

  return changes.map(({ code, path, oldPath }) => {
    const status: FileChange['status'] =
      code.startsWith('A') || code.startsWith('C') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
    const c = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    return { path, ...(oldPath && code.startsWith('R') ? { oldPath } : {}), status, added: c.added, removed: c.removed, binary: c.binary };
  });
}

interface DiffBundle {
  diff: string;
  files: FileChange[];
}

export function parseDiffBundle(output: string): DiffBundle {
  const tokens = output.split('\0');
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const changes: Array<{ code: string; path: string; oldPath?: string }> = [];
  let index = 0;
  const raw = /^:\d+ \d+ [0-9a-f]+ [0-9a-f]+ ([A-Z][0-9]*)$/;
  while (index < tokens.length && tokens[index].startsWith(':')) {
    const match = raw.exec(tokens[index++]);
    const first = tokens[index++];
    if (!match || first === undefined) break;
    const code = match[1];
    if (code.startsWith('R') || code.startsWith('C')) {
      const second = tokens[index++];
      if (second === undefined) break;
      changes.push({ code, oldPath: first, path: second });
    } else {
      changes.push({ code, path: first });
    }
  }
  const counted = /^(\d+|-)\t(\d+|-)\t(.*)$/s;
  for (;;) {
    const token = tokens[index];
    if (token === undefined) break;
    const match = counted.exec(token);
    if (!match) break;
    index += 1;
    let path = match[3];
    if (path === '') {
      index += 1;
      path = tokens[index++] ?? '';
    }
    const binary = match[1] === '-' && match[2] === '-';
    counts.set(path, { added: binary ? 0 : Number(match[1]) || 0, removed: binary ? 0 : Number(match[2]) || 0, binary });
  }
  const diff = tokens
    .slice(index)
    .filter((token) => token !== '')
    .join('\0');
  const files: FileChange[] = changes.map(({ code, path, oldPath }) => {
    const status: FileChange['status'] =
      code.startsWith('A') || code.startsWith('C') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
    const c = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    return { path, ...(oldPath && code.startsWith('R') ? { oldPath } : {}), status, added: c.added, removed: c.removed, binary: c.binary };
  });
  return { diff, files };
}

function inSpec(file: FileChange, specPath: string): boolean {
  return file.path.startsWith(`${specPath}/`);
}

function validateRepoPath(input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input !== 'string' || input.length > 1024 || /[\0\r\n]/.test(input)) {
    throw new HttpError(400, 'path must be a file path inside the repository');
  }
  const path = input.replace(/\\/g, '/');
  if (path.startsWith('/') || path.startsWith('-') || path.startsWith(':') || path.split('/').some((s) => s === '..' || s === '.' || s === '')) {
    throw new HttpError(400, 'path must be a file path inside the repository');
  }
  return path;
}

interface Snapshot {
  startCommit: string;
  startBranch: string | null;
  baseCommit: string;
  files: SpecFileData[];
}

interface LockFile {
  pid: number;
  startTime: string | null;
  instance: string;
  startedAt: string;
}

export class RunEngine {
  readonly store: RunStore;
  private owner = false;
  private holder: LockFile | null = null;
  private readonly instance = randomUUID();
  private readonly lockPath: string;
  private readonly active = new Map<string, Active>();
  private readonly lives = new Map<string, Life>();
  private readonly commands = new Map<string, Promise<void>>();
  private readonly making = new Map<string, Promise<void>>();
  private readonly launching = new Map<string, Promise<void>>();
  private readonly collecting = new Map<string, Promise<void>>();
  private readonly lifecycle = runLifecycle.provide({
    actions: {
      launch: ({ context }) => this.startAgent(context.id),
      announceStop: ({ context }) => this.announceStop(context),
      signalStop: ({ context }) => this.signal(context.id, 'SIGTERM'),
      kill: ({ context }) => this.signal(context.id, 'SIGKILL'),
      finish: ({ context }) => this.finish(context),
    },
    actors: {
      setUp: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(({ input, sendBack, receive }) =>
        this.runScript(input.id, 'setup', sendBack, receive)
      ),
      check: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(({ input, sendBack, receive }) =>
        this.runScript(input.id, 'check', sendBack, receive)
      ),
    },
  });
  private takeover: Promise<void> | null = null;
  private readonly continuing = new Set<string>();
  private prefix = '';
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly pollMs: number;
  private readonly killGraceMs: number;
  private readonly wrapper: string[];
  private readonly places: PlaceOps;
  private readonly onExit = () => this.releaseLock();

  constructor(
    readonly ctx: ServerContext,
    options: EngineOptions = {}
  ) {
    this.store = new RunStore(join(ctx.dataDir, 'runs'), { worktreeDir: ctx.worktreeDir, stateDir: ctx.stateDir });
    this.lockPath = join(ctx.dataDir, 'server.lock');
    this.pollMs = options.pollMs ?? 300;
    this.killGraceMs = options.killGraceMs ?? 5000;
    this.wrapper = options.wrapper && options.wrapper.length > 0 ? [...options.wrapper] : [process.execPath, WRAPPER];
    this.places = { ...REAL_PLACES, ...options.places };
  }

  async init(): Promise<void> {
    ensureDataDir(this.ctx);
    this.store.ensureDir();
    this.store.load();
    if (this.store.ignored > 0) {
      console.warn(`[sakuban] ${this.store.ignored} run record(s) in ${this.store.dir} were not made by Sakuban on this machine and are ignored.`);
    }
    await this.own();
    this.timer = setInterval(() => this.tick(), this.pollMs);
    this.timer.unref();
  }

  close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    const finishing = [...this.commands.values(), ...this.making.values(), ...this.launching.values(), ...this.collecting.values()];
    for (const life of [...this.lives.values()]) life.actor.stop();
    this.lives.clear();
    this.active.clear();
    if (finishing.length === 0) {
      this.releaseLock();
      return Promise.resolve();
    }
    return Promise.allSettled(finishing).then(() => this.releaseLock());
  }

  get isOwner(): boolean {
    return this.owner;
  }

  private acquireLock(): boolean {
    if (this.owner) return true;
    if (this.closed) return false;
    const me: LockFile = { pid: process.pid, startTime: processStartTime(process.pid), instance: this.instance, startedAt: now() };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(this.lockPath, JSON.stringify(me), { flag: 'wx' });
        this.owner = true;
        this.holder = null;
        process.on('exit', this.onExit);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      let held: LockFile | null = null;
      try {
        held = JSON.parse(readFileSync(this.lockPath, 'utf8')) as LockFile;
      } catch {
        held = null;
      }
      if (held && processAlive(held.pid, held.startTime)) {
        this.holder = held;
        return false;
      }
      rmSync(this.lockPath, { force: true });
    }
    return false;
  }

  private releaseLock(): void {
    if (!this.owner) return;
    this.owner = false;
    process.off('exit', this.onExit);
    try {
      const held = JSON.parse(readFileSync(this.lockPath, 'utf8')) as LockFile;
      if (held.instance === this.instance) rmSync(this.lockPath, { force: true });
    } catch {}
  }

  private notOwnerReason(): string {
    if (this.ctx.runMode === 'read-only') return READ_ONLY_REASON;
    const pid = this.holder?.pid;
    return `Another Sakuban server${pid ? ` (process ${pid})` : ''} is managing runs for this workspace. Use that one, or stop it first.`;
  }

  private async own(): Promise<boolean> {
    if (this.ctx.runMode === 'read-only') return false;
    if (!this.owner) {
      if (!this.acquireLock()) return false;
      this.takeover = this.recover().finally(() => {
        this.takeover = null;
      });
    }
    await this.takeover;
    return true;
  }

  private async requireOwner(): Promise<void> {
    if (!(await this.own())) throw new HttpError(409, this.notOwnerReason());
  }

  async availability(repo?: RepoInfo | null, options: { passive?: boolean } = {}): Promise<RunsAvailability> {
    const standingBy = options.passive === true && !this.owner;
    if (standingBy || !(await this.own())) {
      return { available: false, reason: this.notOwnerReason(), blocker: this.ctx.runMode === 'read-only' ? 'read-only' : 'other-server' };
    }
    return this.repoProblem(repo === undefined ? await repoInfo(this.ctx.root) : repo) ?? { available: true, reason: null };
  }

  private repoProblem(repo: RepoInfo | null): (RunsAvailability & { available: false; reason: string }) | null {
    if (!repo) {
      return {
        available: false,
        reason: 'This folder is not a git repository, so runs cannot start. Run `git init` here and make a first commit.',
        blocker: 'no-repository',
      };
    }
    if (!repo.head) {
      return { available: false, reason: 'This repository has no commits yet. Make a first commit, then runs can start.', blocker: 'no-commits' };
    }
    if (repo.operation) {
      return {
        available: false,
        reason: `A ${repo.operation} is in progress in this repository. Finish it or abort it (\`git ${repo.operation} --continue\` or \`--abort\`), then runs can start.`,
        blocker: 'operation',
      };
    }
    return null;
  }

  private async requireRepo(): Promise<RepoInfo> {
    await this.requireOwner();
    const repo = await repoInfo(this.ctx.root);
    const problem = this.repoProblem(repo);
    if (problem) throw new HttpError(409, problem.reason);
    this.prefix = repo!.prefix;
    return repo!;
  }

  private worktreeAt(run: Run): string | null {
    return run.worktreePath && !run.worktreeRemoved && existsSync(run.worktreePath) ? run.worktreePath : null;
  }

  private workdir(run: Run): string | null {
    if (!run.worktreePath || run.worktreeRemoved) return null;
    const dir = join(run.worktreePath, this.prefix);
    return existsSync(dir) ? dir : null;
  }

  private inUse(run: Run): boolean {
    return isActive(run) || this.lives.has(run.id);
  }

  list(): Run[] {
    if (!this.owner) this.store.load(true);
    return this.store.list();
  }

  get(id: unknown): Run {
    if (!this.owner) this.store.load(true);
    return this.store.require(id);
  }

  context(id: unknown): { context: string } {
    const run = this.get(id);
    return { context: this.store.readText(run.id, 'context') ?? '' };
  }

  events(id: unknown): RunEvent[] {
    const run = this.get(id);
    return this.store.readEvents(run.id);
  }

  private async snapshot(repo: RepoPaths, commit: boolean): Promise<Snapshot> {
    const top = repo.toplevel;
    const spec = specRepoPath(this.ctx, repo);
    return withRepoLock(repo.commonDir, async () => {
      const { head, tree: headTree, branch } = await headTreeAndBranch(top);
      const status = await gitOk(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', `:(top,literal)${spec}`]);
      let base = head;
      let tree = headTree;
      if (status) {
        const dir = mkdtempSync(join(tmpdir(), 'sakuban-index-'));
        try {
          const env = { GIT_INDEX_FILE: join(dir, 'index') };
          await gitOk(top, ['read-tree', head], { env });
          await gitOk(top, ['add', '-A', '--', `:(top,literal)${spec}`], { env });
          const written = await gitOk(top, ['write-tree'], { env });
          if (written !== tree) {
            tree = written;
            if (commit) {
              const identity = await commitIdentityEnv(top);
              base = await gitOk(
                top,
                ['commit-tree', '--no-gpg-sign', '-p', head, '-m', `Sakuban: snapshot of uncommitted changes in ${spec}/`, written],
                { env: identity }
              );
            }
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      const files = await this.readSpecTree(top, tree, spec);
      return { startCommit: head, startBranch: branch, baseCommit: base, files };
    });
  }

  private async readSpecTree(top: string, tree: string, spec: string): Promise<SpecFileData[]> {
    const listing = await git(top, ['ls-tree', '-r', '-z', `${tree}:${spec}`]);
    if (listing.code !== 0) return [];
    const entries: Array<{ object: string; path: string }> = [];
    for (const record of listing.stdout.split('\0')) {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(record);
      if (!match) continue;
      const [, mode, type, object, path] = match;
      if (type !== 'blob' || mode === '120000' || !/\.md$/i.test(path) || path.split('/').some((s) => s.startsWith('.'))) continue;
      entries.push({ object, path });
    }
    const contents = await readBlobs(top, entries.map((e) => e.object));
    return entries.flatMap((entry, i) => {
      const content = contents[i];
      return content === null ? [] : [{ path: entry.path, content, hash: hashText(content), mtimeMs: 0 }];
    });
  }

  private async branchNamespace(top: string): Promise<string> {
    const refs = await existingRefs(top, ['refs/heads/sakuban', 'refs/heads/sakuban-runs']);
    if (!refs.has('refs/heads/sakuban')) return 'sakuban/';
    if (!refs.has('refs/heads/sakuban-runs')) return 'sakuban-runs/';
    return 'sakuban-run-';
  }

  private publish(run: Run): void {
    this.ctx.bus.publish({ type: 'run', run });
  }

  private keep(run: Run): void {
    this.store.save(run);
    this.publish(run);
  }

  private emit(id: string, events: ParsedEvent[]): void {
    if (events.length === 0) return;
    const stamped: RunEvent[] = events.map((e) => ({ seq: this.store.nextSeq(id), at: now(), ...e }));
    this.store.appendEvents(id, stamped);
    for (const event of stamped) this.ctx.bus.publish({ type: 'run-event', runId: id, event });
  }

  private status(id: string, text: string, isError = false): void {
    this.emit(id, [{ kind: isError ? 'error' : 'status', text, ...(isError ? { isError: true } : {}) }]);
  }

  async start(body: unknown): Promise<Run[]> {
    const request = (body ?? {}) as Record<string, unknown>;
    const sectionRef = request.sectionRef;
    if (typeof sectionRef !== 'string' || !sectionRef.trim() || sectionRef.length > 1000) throw new HttpError(400, 'sectionRef is required');
    const scope = request.scope;
    if (scope !== 'slice' && scope !== 'chain') throw new HttpError(400, 'scope must be "slice" or "chain"');
    const expected = request.expectedRevision;
    if (expected !== undefined && expected !== null && typeof expected !== 'string') throw new HttpError(400, 'expectedRevision must be a string');
    const rawTargets = request.targets;
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) throw new HttpError(400, 'Choose at least one agent and model');
    if (rawTargets.length > 12) throw new HttpError(400, 'At most 12 runs can be started at once');

    const repo = await this.requireRepo();

    const targets = [];
    for (const raw of rawTargets as RunTarget[]) {
      if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Each target needs an agentId');
      const agent = await getAgent(this.ctx, raw.agentId);
      if (!agent.info.available) throw new HttpError(409, `${agent.info.label} is not available: ${agent.info.reason ?? 'unknown reason'}`);
      targets.push({ agent, model: validateModel(raw.model), effort: validateEffort(agent.spec, raw.effort) });
    }

    const snapshot = await this.snapshot(repo, true);
    const ws = workspaceOf(this.ctx, snapshot.files);
    const compiled = compileContext(ws, sectionRef, scope as RunScope, { specDir: this.ctx.specDir });
    if (!compiled) throw new HttpError(404, `There is no section ${sectionRef} in the specification`);
    if (expected && expected !== compiled.revision) {
      const message =
        'The specification changed after the context was shown, so the runs were not started. Review the context again and start them once more.';
      throw new HttpError(409, message, { error: message, revision: compiled.revision });
    }
    const section = ws.sectionByRef.get(compiled.targetRef)!;
    const namespace = await this.branchNamespace(repo.toplevel);

    const runs: Run[] = [];
    try {
      for (const target of targets) runs.push(await this.createRun(repo, snapshot, compiled, section, scope as RunScope, target, namespace));
    } finally {
      this.pump();
    }
    return runs;
  }

  private async createRun(
    repo: RepoInfo,
    snapshot: Snapshot,
    compiled: NonNullable<ReturnType<typeof compileContext>>,
    section: { id: string; title: string },
    scope: RunScope,
    target: { agent: Awaited<ReturnType<typeof getAgent>>; model: string | null; effort: string | null },
    namespace: string
  ): Promise<Run> {
    const id = newRunId();
    const run: Run = {
      id,
      sectionRef: compiled.targetRef,
      sectionTitle: section.title,
      scope,
      coveredRefs: compiled.coveredRefs,
      agentId: target.agent.spec.id,
      agentLabel: target.agent.info.label,
      agentVersion: target.agent.info.version,
      model: target.model,
      resolvedModel: null,
      effort: target.effort,
      command: [],
      sessionId: target.agent.spec.adapter.capabilities.presetSessionId ? randomUUID() : null,
      parentRunId: null,
      continuation: null,
      revision: compiled.revision,
      contextChars: compiled.chars,
      contextTokensEstimate: compiled.tokensEstimate,
      contextParts: compiled.parts,
      status: 'queued',
      endReason: null,
      createdAt: now(),
      startedAt: null,
      finishedAt: null,
      startCommit: snapshot.startCommit,
      startBranch: snapshot.startBranch,
      baseCommit: snapshot.baseCommit,
      branch: branchNameFor(namespace, section.id, id),
      worktreePath: join(this.ctx.worktreeDir, id),
      worktreeRemoved: false,
      usage: emptyUsage(),
      outcome: null,
      verdict: null,
      error: null,
      exitCode: null,
    };
    this.store.writeText(id, 'context', compiled.text);
    this.keep(run);
    const isolation = target.agent.spec.isolation;
    const life = this.begin(id, 'preparing', this.ctx.scripts.setup !== null && isolation === 'off');
    const problem = await this.createWorktree(repo, run);
    if (problem !== null) {
      life.actor.send({ type: 'FAILED', error: problem });
      await life.ended;
    } else if (this.closed || !this.owner) {
      life.actor.send({ type: 'FAILED', error: 'Sakuban stopped before this run started.' });
      await life.ended;
    } else if (isolation === 'off') {
      life.actor.send({ type: 'READY' });
      this.pump();
    } else {
      if (this.ctx.scripts.setup || this.ctx.scripts.check) {
        this.status(id, 'The workspace’s setup and check commands are not run for an isolated run: they would run its code on your machine');
      }
      run.isolation = this.placeFor(id, isolation);
      this.keep(run);
      this.trackInFlight(
        this.making,
        id,
        this.makeIsolated(repo, id, isolation, target.agent.spec.program).then(
          (failure) => {
            this.tell(id, failure === null ? { type: 'READY' } : { type: 'FAILED', error: failure });
            this.pump();
          },
          (error: unknown) => this.tell(id, { type: 'FAILED', error: (error as Error).message })
        )
      );
    }
    return this.store.get(id) ?? run;
  }

  private placeFor(id: string, mode: RunIsolation['mode']): RunIsolation {
    return mode === 'container'
      ? { mode: 'container', volume: placeName(id), image: this.ctx.user.container.image }
      : { mode: 'sandbox', sandbox: placeName(id) };
  }

  private async makeIsolated(repo: RepoInfo, id: string, mode: RunIsolation['mode'], agentProgram: string): Promise<string | null> {
    const run = this.store.get(id);
    if (!run) return 'The run’s record is gone.';
    try {
      run.isolation = await this.places.makePlace(this.ctx, repo, run, mode, agentProgram, (text) => this.status(id, text));
      this.keep(run);
      return null;
    } catch (error) {
      const place = run.isolation ?? this.placeFor(id, mode);
      try {
        await this.places.removePlace(this.ctx, place);
        run.isolation = null;
        this.keep(run);
      } catch (removal) {
        this.status(
          id,
          `What was made of the run’s ${mode} could not be removed: ${(removal as Error).message}. Removing the run tries again.`,
          true
        );
      }
      return `The run’s ${mode === 'container' ? 'container' : 'sandbox'} could not be made: ${(error as Error).message}`;
    }
  }

  private async createWorktree(repo: RepoInfo, run: Run): Promise<string | null> {
    try {
      mkdirSync(this.ctx.worktreeDir, { recursive: true });
      await withRepoLock(repo.commonDir, () =>
        gitRetry(repo.toplevel, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-b', run.branch!, '--', run.worktreePath!, run.baseCommit!])
      );
      const base = run.baseCommit === run.startCommit ? run.baseCommit!.slice(0, 8) : `${run.baseCommit!.slice(0, 8)} (your commit plus a snapshot of the uncommitted specification)`;
      this.status(run.id, `Created worktree ${run.worktreePath} on branch ${run.branch}, from ${base}`);
      if (existsSync(join(run.worktreePath!, '.gitmodules'))) {
        this.status(run.id, 'This repository has submodules; they are not checked out in run worktrees.');
      }
      return null;
    } catch (error) {
      run.worktreeRemoved = true;
      return `The worktree could not be created: ${(error as Error).message}`;
    }
  }

  private begin(id: string, from: LifecycleInput['from'], setup = false): Life {
    const actor = createActor(this.lifecycle, { input: { id, from, killGraceMs: this.killGraceMs, setup }, clock: quietClock });
    let settle = () => {};
    const life: Life = { actor, ended: new Promise<void>((resolve) => (settle = resolve)) };
    const leave = () => {
      if (this.lives.get(id) === life) this.lives.delete(id);
      settle();
      this.pump();
    };
    actor.subscribe({
      complete: leave,
      error: (error) => {
        console.error(`[sakuban] run ${id} is no longer followed:`, error);
        leave();
      },
    });
    this.lives.set(id, life);
    actor.start();
    return life;
  }

  private tell(id: string, event: LifecycleEvent): void {
    this.lives.get(id)?.actor.send(event);
  }

  private attempt(id: string, what: string, effect: () => void): void {
    try {
      effect();
    } catch (error) {
      console.error(`[sakuban] run ${id}: ${what} failed:`, error);
    }
  }

  private pump(): void {
    if (!this.owner || this.closed) return;
    let slots = this.ctx.config.maxParallelRuns;
    for (const life of this.lives.values()) if (holdsSlot(life.actor.getSnapshot())) slots--;
    for (const run of this.store.list().reverse()) {
      if (slots <= 0) break;
      const life = this.lives.get(run.id);
      if (!life?.actor.getSnapshot().matches('waiting')) continue;
      slots--;
      life.actor.send({ type: 'LAUNCH' });
    }
  }

  private startAgent(id: string): void {
    this.trackInFlight(
      this.launching,
      id,
      this.launch(id).then(
        () => this.tell(id, { type: 'STARTED' }),
        (error: unknown) => {
          if (this.active.has(id)) return this.tell(id, { type: 'STARTED' });
          const refused = error instanceof LaunchRefused;
          if (!refused) console.error('[sakuban] run could not start:', error);
          this.tell(id, { type: 'FAILED', error: refused ? error.message : `The agent could not be started: ${(error as Error).message}` });
        }
      )
    );
  }

  private trackInFlight(bucket: Map<string, Promise<void>>, id: string, work: Promise<unknown>): void {
    const done: Promise<void> = work.then(() => undefined, () => undefined);
    const forgotten: Promise<void> = done.finally(() => {
      if (bucket.get(id) === forgotten) bucket.delete(id);
    });
    bucket.set(id, forgotten);
  }

  private async stopPlaceQuietly(id: string, isolation: RunIsolation): Promise<void> {
    try {
      await this.places.stopPlace(this.ctx, isolation);
    } catch (error) {
      console.error(`[sakuban] run ${id}: the place could not be stopped:`, error);
    }
  }

  private parserKind(agentId: string): ParserKind {
    return agentSpecs(this.ctx).find((s) => s.id === agentId)?.adapter.parser ?? 'text';
  }

  private async launch(id: string): Promise<void> {
    const run = this.store.get(id);
    if (!run || run.status !== 'queued') throw new LaunchRefused('The run is no longer waiting to start.');

    const agent = await getAgent(this.ctx, run.agentId).catch(() => null);
    if (!agent || !agent.info.available || !agent.executable) {
      throw new LaunchRefused(`${run.agentLabel} is not available: ${agent?.info.reason ?? 'it is no longer configured'}`);
    }
    const repo = await repositoryPaths(this.ctx.root);
    const cwd = run.worktreePath ? join(run.worktreePath, repo?.prefix ?? '') : null;
    if (!cwd || run.worktreeRemoved || !existsSync(cwd)) throw new LaunchRefused('The run’s worktree is missing.');

    const parentCollect = run.parentRunId ? this.collecting.get(run.parentRunId) : undefined;
    if (parentCollect) await parentCollect;

    let place: PlaceLaunch | null = null;
    if (run.isolation) {
      if (!repo) throw new LaunchRefused('The repository is missing.');
      try {
        place = await this.places.preparePlace(this.ctx, repo, run, run.isolation, agent.executable, repo.prefix);
      } catch (error) {
        await this.stopPlaceQuietly(id, run.isolation);
        throw new LaunchRefused(`The run’s ${run.isolation.mode} could not be started: ${(error as Error).message}`);
      }
    }

    if (this.closed || !this.owner) {
      if (place && run.isolation) await this.stopPlaceQuietly(id, run.isolation);
      throw new LaunchRefused('Sakuban stopped before the agent could be started.');
    }

    const paths = this.store.paths(id);
    const prompt = this.store.readText(id, 'context') ?? '';
    const sessionDir = join(this.ctx.stateDir, 'pi-sessions');
    if (!place) mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    let plan;
    try {
      plan = buildLaunch(agent.spec, {
        model: run.model,
        effort: run.effort,
        sessionId: run.sessionId,
        resume: run.parentRunId !== null,
        promptFile: paths.context,
        prompt,
        isolation: place?.isolation ?? { mode: 'off', sessionDir },
      });
    } catch (error) {
      throw new LaunchRefused((error as Error).message);
    }
    const display = place ? place.wrap(plan.display) : [agent.executable, ...plan.display.slice(1)];
    plan.argv = place ? place.wrap(plan.argv) : [agent.executable, ...plan.argv.slice(1)];
    const agentCwd = place?.cwd ?? cwd;

    rmSync(paths.exit, { force: true });
    const stdoutOffset = existsSync(paths.stdout) ? fstatSize(paths.stdout) : 0;
    const stderrOffset = existsSync(paths.stderr) ? fstatSize(paths.stderr) : 0;
    const out = openSync(paths.stdout, 'a');
    const err = openSync(paths.stderr, 'a');
    const input = plan.stdin ? openSync(paths.context, 'r') : 'ignore';
    let child: ChildProcess;
    try {
      const [wrapperProgram, ...wrapperArgs] = this.wrapper;
      child = spawn(wrapperProgram, [...wrapperArgs, paths.exit, ...plan.argv], {
        cwd: agentCwd,
        detached: true,
        stdio: [input, out, err],
        env: { ...agentEnv(id, agentCwd), ...agent.spec.adapter.env, ...place?.env },
      });
    } catch (error) {
      throw new LaunchRefused(`The agent could not be started: ${(error as Error).message}`);
    } finally {
      closeSync(out);
      closeSync(err);
      if (typeof input === 'number') closeSync(input);
    }
    if (!child.pid) {
      child.on('error', () => undefined);
      throw new LaunchRefused('The agent could not be started.');
    }
    child.unref();
    const pid = child.pid;
    const startTime = processStartTime(pid);
    this.store.writeProc(id, { pid, startTime, spawnedAt: now(), stdoutOffset, stderrOffset });

    const active = this.track(id, {
      parser: createParser(this.parserKind(run.agentId)),
      pid,
      startTime,
      child,
      stdoutOffset,
      stderrOffset,
      deadline: Date.now() + this.ctx.user.runTimeoutMinutes * 60_000,
    });
    child.on('exit', (code, signal) => {
      active.exited ??= { code, signal, at: now() };
    });
    child.on('error', (error) => {
      active.exited ??= { code: null, signal: null, error: error.message, at: now() };
    });

    run.status = 'running';
    run.startedAt = now();
    run.command = display;
    this.store.save(run);
    this.status(id, `Started ${run.agentLabel}${run.model ? ` (${run.model})` : ''} ${place ? place.where : `in ${cwd}`}`);
    this.publish(run);
  }

  private track(
    id: string,
    init: Pick<Active, 'parser' | 'pid' | 'startTime' | 'child' | 'stdoutOffset' | 'stderrOffset' | 'deadline'>
  ): Active {
    const active: Active = {
      id,
      ...init,
      exited: null,
      stdoutRest: new LineBuffer(),
      stderrRest: new LineBuffer(),
      stderrEvents: 0,
      identityCheckedAt: Date.now(),
      lastSaved: 0,
    };
    this.active.set(id, active);
    return active;
  }

  private tick(): void {
    if (this.closed) return;
    for (const active of [...this.active.values()]) {
      try {
        this.service(active);
      } catch (error) {
        console.error('[sakuban] run follow-up failed:', error);
      }
    }
  }

  private service(active: Active): void {
    const life = this.lives.get(active.id);
    if (!life || !isFollowed(life.actor.getSnapshot())) return;
    this.drain(active);
    let ended: boolean;
    if (active.child) {
      active.exited ??= this.recordedExit(active.id);
      ended = active.exited !== null;
    } else if (!processAlive(active.pid, null)) {
      ended = true;
    } else if (Date.now() - active.identityCheckedAt > 5000) {
      active.identityCheckedAt = Date.now();
      ended = !processAlive(active.pid, active.startTime);
    } else {
      ended = false;
    }
    if (ended) life.actor.send({ type: 'EXITED' });
    else if (Date.now() > active.deadline) life.actor.send({ type: 'TIMEOUT' });
  }

  private recordedExit(id: string): ExitInfo | null {
    const file = this.store.paths(id).exit;
    return existsSync(file) ? this.store.readExit(id) : null;
  }

  private drain(active: Active, flush = false): void {
    const paths = this.store.paths(active.id);
    const events: ParsedEvent[] = [];

    let budget = DRAIN_LIMIT;
    function readLines(file: string, offset: number, rest: LineBuffer) {
      const lines: string[] = [];
      let consumed = 0;
      do {
        const chunk = readFrom(file, offset + consumed + rest.length, budget);
        const split = rest.push(chunk);
        for (const line of split.lines) lines.push(line);
        consumed += split.consumed;
        if (!flush) budget -= chunk.length;
        if (!flush || chunk.length < budget) break;
      } while (flush);
      if (flush && rest.length) {
        consumed += rest.length;
        lines.push(rest.finish());
      }
      return { lines, consumed };
    }

    const out = readLines(paths.stdout, active.stdoutOffset, active.stdoutRest);
    active.stdoutOffset += out.consumed;
    const outLines = out.lines;
    for (const line of outLines) events.push(...active.parser.feed(line));

    const err = readLines(paths.stderr, active.stderrOffset, active.stderrRest);
    active.stderrOffset += err.consumed;
    const errLines = err.lines;
    for (const line of errLines) {
      if (!line.trim()) continue;
      active.stderrEvents++;
      if (active.stderrEvents <= STDERR_EVENT_LIMIT) events.push({ kind: 'stderr', text: line });
      else if (active.stderrEvents === STDERR_EVENT_LIMIT + 1) {
        events.push({ kind: 'status', text: `Further standard error output is only in ${paths.stderr}` });
      }
    }

    if (events.length === 0 && outLines.length === 0) return;
    this.emit(active.id, events);
    const proc = this.store.readProc(active.id);
    if (proc) this.store.writeProc(active.id, { ...proc, stdoutOffset: active.stdoutOffset, stderrOffset: active.stderrOffset });

    const run = this.store.get(active.id);
    if (!run) return;
    this.adopt(run, active.parser);
    if (Date.now() - active.lastSaved > 1000 || flush) {
      active.lastSaved = Date.now();
      this.keep(run);
    }
  }

  private adopt(run: Run, parser: AgentParser): void {
    run.usage = parser.usage();
    run.sessionId ??= parser.sessionId;
    if (parser.sessionSaved !== null && run.parentRunId === null) run.sessionSaved = parser.sessionSaved;
    run.resolvedModel = parser.resolvedModel ?? run.resolvedModel;
  }

  private announceStop(context: LifecycleContext): void {
    const text = context.stopReason === 'timeout' ? `Stopping: the run exceeded ${this.ctx.user.runTimeoutMinutes} minutes` : 'Cancelling';
    this.attempt(context.id, 'writing to its log', () => this.status(context.id, text));
  }

  private signal(id: string, signal: 'SIGTERM' | 'SIGKILL'): void {
    const active = this.active.get(id);
    if (!active) return;
    this.attempt(id, `sending ${signal}`, () => {
      if (signal === 'SIGKILL' && !processAlive(active.pid, active.startTime)) return;
      signalGroup(active.pid, signal);
    });
  }

  async cancel(id: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    const life = this.lives.get(run.id);
    if (!life) {
      if (isActive(run)) throw new HttpError(409, 'This run is not being followed by this server');
      return run;
    }
    life.actor.send({ type: 'CANCEL' });
    const patience = pause(this.killGraceMs + 2000);
    await Promise.race([life.ended, patience.done]);
    patience.cancel();
    return this.store.get(run.id) ?? run;
  }

  private finish(context: LifecycleContext): void {
    const { id } = context;
    const active = this.active.get(id);
    const run = this.store.get(id);
    const work: Promise<boolean> = active
      ? this.finalize(active, context.stopReason)
      : run
        ? this.finishUnstarted(run, context.unstarted ?? { status: 'failed', endReason: 'interrupted', error: null }).then(() => false)
        : Promise.resolve(false);
    this.trackInFlight(this.collecting, id, work);
    void work
      .catch((error) => {
        this.abandon(id, `This run could not be finalised: ${(error as Error).message}`, error);
        return false;
      })
      .then((check) => this.tell(id, { type: 'FINISHED', check }));
  }

  private abandon(id: string, message: string, error: unknown): void {
    console.error(`[sakuban] run ${id}: ${message}`, error);
    const run = this.store.get(id);
    if (!run || !isActive(run)) return;
    Object.assign(run, { status: 'failed' as RunStatus, endReason: 'interrupted' as RunEndReason, error: message, finishedAt: now() });
    try {
      this.keep(run);
    } catch {}
  }

  private async finishUnstarted(run: Run, how: Unstarted): Promise<void> {
    if (run.isolation && run.parentRunId === null) {
      const isolation = run.isolation;
      try {
        await this.places.removePlace(this.ctx, isolation);
        run.isolation = null;
      } catch (error) {
        this.status(run.id, `The run’s ${isolation.mode} could not be removed: ${(error as Error).message}. Removing the run tries again.`, true);
      }
    }
    let outcome: RunOutcome | null = null;
    try {
      outcome = await this.measure(run, null);
    } catch {
      outcome = null;
    }
    if (how.error) run.error = how.error;
    run.status = how.status;
    run.endReason = how.endReason;
    run.finishedAt = now();
    run.outcome = outcome;
    this.store.save(run);
    if (run.error) this.status(run.id, run.error, true);
    this.status(run.id, how.status === 'cancelled' ? 'Cancelled before it started' : 'Did not start');
    this.publish(run);
  }

  private async finalize(active: Active, stopReason: StopReason | null): Promise<boolean> {
    const id = active.id;
    try {
      this.drain(active, true);
      const run = this.store.get(id);
      if (!run) return false;
      const exit = this.store.readExit(id) ?? active.exited;

      const adapter = agentSpecs(this.ctx).find((spec) => spec.id === run.agentId)?.adapter;
      if (adapter?.capabilities.readBack) await this.readSessionRecord(adapter, active, run);
      if (active.child || processAlive(active.pid, active.startTime)) {
        signalGroup(active.pid, 'SIGTERM');
        this.killGroupLater(active.pid);
      }

      const parser = active.parser;
      this.adopt(run, parser);
      run.exitCode = exit?.code ?? null;
      run.agentExitedAt = exit?.at ?? this.lastOutputAt(id);

      let status: RunStatus;
      let endReason: RunEndReason;
      let error: string | null = null;
      let resetsAt: string | null = null;
      const terminal = parser.terminal;
      const failure = parser.failure;
      if (stopReason === 'cancelled') {
        status = 'cancelled';
        endReason = 'cancelled';
      } else if (stopReason === 'timeout' && failure?.kind === 'usage-limit') {
        status = 'failed';
        endReason = 'usage-limit';
        error = `${failure.message} Stopped after ${this.ctx.user.runTimeoutMinutes} minutes while waiting for it to reset.`;
        resetsAt = failure.resetsAt;
      } else if (stopReason === 'timeout') {
        status = 'failed';
        endReason = 'timeout';
        error = `Stopped after ${this.ctx.user.runTimeoutMinutes} minutes`;
      } else if (!exit) {
        status = 'failed';
        endReason = 'interrupted';
        error = 'The agent stopped without recording how it ended (it was killed, or the machine restarted)';
      } else if (exit.error) {
        status = 'failed';
        endReason = 'spawn-failed';
        error = `The agent could not be started: ${exit.error}`;
      } else if (exit.code === 0 && (!parser.expectsTerminal || terminal?.ok === true) && terminal?.ok !== false) {
        status = 'succeeded';
        endReason = 'completed';
      } else if (failure) {
        status = 'failed';
        endReason = failure.kind;
        error = failure.message;
        resetsAt = failure.kind === 'usage-limit' ? failure.resetsAt : null;
      } else {
        status = 'failed';
        endReason = 'agent-error';
        error =
          terminal?.message ??
          (exit.code === 0
            ? 'The agent exited without reporting a result'
            : `The agent exited with ${exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`}`);
        if (exit.code !== 0 && !terminal?.message) {
          const tail = lastLines(this.store.paths(id).stderr, 3);
          if (tail) error += `: ${tail}`;
        }
      }

      let broughtOut = true;
      if (run.isolation) {
        const why = await this.bringOut(run);
        if (why !== null) {
          broughtOut = false;
          run.agentEnding = { status, endReason, error, resetsAt, summary: parser.summary };
          status = 'failed';
          endReason = 'bring-out-failed';
          error = why;
        } else if (run.parentRunId !== null) {
          await this.settleParentBringOut(run);
        }
      } else if (this.worktreeAt(run)) {
        try {
          if (await this.commitLeftovers(run)) this.status(id, 'Committed the changes the agent left uncommitted');
        } catch (e) {
          this.status(id, `Uncommitted changes could not be committed: ${(e as Error).message}`, true);
        }
      }
      if (broughtOut) {
        try {
          run.outcome = await this.measure(run, parser.summary);
        } catch (e) {
          this.status(id, `The changes could not be measured: ${(e as Error).message}`, true);
        }
      } else {
        run.outcome = null;
      }
      const check = status === 'succeeded' && (await this.checkable(run));

      run.status = status;
      run.endReason = endReason;
      run.error = error;
      run.resetsAt = resetsAt;
      run.finishedAt = now();
      this.store.save(run);
      this.status(id, `Finished: ${status}${error ? ` (${error})` : ''}`, status === 'failed');
      this.publish(run);
      return check;
    } finally {
      this.active.delete(id);
      this.store.removeProc(id);
    }
  }

  private async bringOutWork(run: Run, again: boolean): Promise<string | null> {
    const isolation = run.isolation!;
    const where = isolation.mode === 'container' ? 'its container' : 'its sandbox';
    try {
      const repo = await repositoryPaths(this.ctx.root);
      if (!repo) throw new Error('the repository is missing');
      const { head, committed, warning } = await this.places.collectPlace(this.ctx, repo, run, isolation);
      if (committed) this.status(run.id, `Committed the changes the agent left uncommitted, in ${where}`);
      if (warning) this.status(run.id, warning);
      this.status(run.id, `Brought the work out of ${where}${again ? ' again' : ''}: ${run.branch} is at ${head.slice(0, 8)}`);
      return null;
    } catch (error) {
      return `The work could not be brought out of ${where}: ${(error as Error).message}`;
    }
  }

  private async bringOut(run: Run): Promise<string | null> {
    const why = await this.bringOutWork(run, false);
    if (why === null) return null;
    const message = `${why}. It is kept there; continuing the run, or bringing it out again, tries again.`;
    this.status(run.id, message, true);
    return message;
  }

  async bringOutAgain(id: unknown): Promise<Run> {
    await this.requireOwner();
    if (this.closed) throw new HttpError(409, 'Sakuban is stopping, so the work cannot be brought out now.');
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'The run is still in progress.');
    if (!run.isolation) throw new HttpError(409, 'This run did not run in a container or sandbox.');
    if (run.endReason !== 'bring-out-failed' || !run.agentEnding) {
      throw new HttpError(409, 'This run’s work is not waiting to be brought out.');
    }
    const holder = this.store.all().find((other) => other.parentRunId === run.id && (isActive(other) || other.startedAt !== null));
    if (holder) {
      throw new HttpError(409, 'This run was continued, and the continuation holds its place; bring its work out instead.');
    }
    if (this.continuing.has(run.id)) throw new HttpError(409, 'This run is already being continued or resumed.');
    if (!(await this.places.placeExists(this.ctx, run.isolation))) {
      throw new HttpError(409, 'This run’s place is not available now, so its work cannot be brought out.');
    }
    if (this.collecting.has(run.id)) throw new HttpError(409, 'This run’s work is already being brought out.');
    const work = this.collectAgain(run);
    this.trackInFlight(this.collecting, run.id, work);
    return work;
  }

  private async collectAgain(run: Run): Promise<Run> {
    const why = await this.bringOutWork(run, true);
    if (why === null) {
      const ending = run.agentEnding!;
      await this.restoreEnding(run, ending);
      this.status(run.id, `The run’s own ending is back: ${ending.status}${ending.endReason ? ` (${ending.endReason})` : ''}`);
      this.publish(run);
    } else {
      const message = `${why}. It is kept there; bringing it out again may work.`;
      Object.assign(run, { status: 'failed' as RunStatus, endReason: 'bring-out-failed' as RunEndReason, error: message });
      this.store.save(run);
      this.status(run.id, message, true);
      this.publish(run);
    }
    return this.store.get(run.id)!;
  }

  private async restoreEnding(run: Run, ending: RunEnding): Promise<void> {
    try {
      run.outcome = await this.measure(run, ending.summary ?? null);
    } catch (error) {
      run.outcome = null;
      this.status(run.id, `The changes could not be measured: ${(error as Error).message}`, true);
    }
    run.status = ending.status;
    run.endReason = ending.endReason;
    run.error = ending.error;
    run.resetsAt = ending.resetsAt ?? null;
    run.agentEnding = null;
    this.store.save(run);
  }

  private async settleParentBringOut(child: Run): Promise<void> {
    const parent = child.parentRunId ? this.store.get(child.parentRunId) : undefined;
    if (!parent || parent.endReason !== 'bring-out-failed' || !parent.agentEnding) return;
    await this.restoreEnding(parent, parent.agentEnding);
    this.status(parent.id, `Run ${child.id} brought out the work kept in its place, so its own ending is back`);
    this.publish(parent);
  }

  private lastOutputAt(id: string): string | null {
    const paths = this.store.paths(id);
    const times = [modifiedAt(paths.stdout), modifiedAt(paths.stderr)].filter((t): t is number => t !== null);
    return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
  }

  private async checkable(run: Run): Promise<boolean> {
    if (run.isolation) return false;
    if (!this.ctx.scripts.check || !this.workdir(run)) return false;
    const status = await git(run.worktreePath!, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (status.code === 0 && status.stdout === '') return true;
    this.status(run.id, 'The check was not run: the worktree has changes that could not be committed', true);
    return false;
  }

  private runScript(
    id: string,
    kind: 'setup' | 'check',
    sendBack: (event: LifecycleEvent) => void,
    receive: (listener: (command: ScriptCommand) => void) => void
  ): () => void {
    const config = kind === 'setup' ? this.ctx.scripts.setup : this.ctx.scripts.check;
    const label = kind === 'setup' ? 'Setup' : 'Check';
    const run = this.store.get(id);
    const cwd = run ? this.workdir(run) : null;
    if (!run || !config || !cwd) {
      queueMicrotask(() => sendBack({ type: 'SCRIPT_DONE', passed: false, error: `The ${kind} command could not run: the run's worktree is missing` }));
      return () => {};
    }
    const handle: ScriptHandle = startScript({
      config,
      cwd,
      env: agentEnv(id, cwd),
      logFile: this.store.paths(id)[kind === 'setup' ? 'setupLog' : 'checkLog'],
      killGraceMs: this.killGraceMs,
      onSpawn: (pid) => this.store.writeScriptProc(id, { kind, pid, startTime: processStartTime(pid) }),
    });
    receive(() => handle.stop('cancelled'));
    this.recordScript(id, kind, handle.started);
    this.status(id, `${label}: ${config.command.join(' ')}`);
    const work = handle.done
      .then(async (result) => {
        this.store.removeScriptProc(id);
        if (kind === 'check') result = await this.undoCheck(run, result);
        this.recordScript(id, kind, result);
        this.status(id, describeScript(label, result), !result.passed);
        if (!this.closed) {
          sendBack({ type: 'SCRIPT_DONE', passed: result.passed, error: result.passed ? null : (result.error ?? describeScript(label, result)) });
        }
      })
      .catch((error) => {
        console.error(`[sakuban] run ${id}: the ${kind} command could not be recorded:`, error);
        if (!this.closed) sendBack({ type: 'SCRIPT_DONE', passed: false, error: `The ${kind} command could not be recorded` });
      })
      .finally(() => this.commands.delete(id));
    this.commands.set(id, work);
    return () => handle.stop('shutdown');
  }

  private recordScript(id: string, kind: 'setup' | 'check', result: ScriptResult): void {
    const run = this.store.get(id);
    if (!run) return;
    run[kind] = result;
    this.keep(run);
  }

  private async undoCheck(run: Run, result: ScriptResult): Promise<ScriptResult> {
    const wt = run.worktreePath;
    if (!wt || run.worktreeRemoved || !existsSync(wt)) return result;
    let left: string;
    try {
      const repo = await repositoryPaths(wt);
      left = await withRepoLock(repo?.commonDir ?? wt, async () => {
        await gitRetry(wt, ['reset', '--hard', '--quiet', run.outcome?.headCommit ?? 'HEAD']);
        await gitRetry(wt, ['clean', '-d', '--force', '--force', '--quiet']);
        return gitOk(wt, ['status', '--porcelain=v1', '--untracked-files=all']);
      });
    } catch (error) {
      left = (error as Error).message;
    }
    if (!left.trim()) return result;
    const what = `What the check changed in the worktree could not all be undone: ${left.trim().split('\n').slice(0, 5).join('; ')}`;
    this.status(run.id, what, true);
    return { ...result, passed: false, error: result.error ? `${result.error}. ${what}` : what };
  }

  private killGroupLater(pid: number): void {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {}
    }, this.killGraceMs);
    timer.unref();
  }

  private async readSessionRecord(adapter: AgentAdapter, active: Active, run: Run): Promise<void> {
    if (!adapter.readBack) return;
    const agent = await getAgent(this.ctx, run.agentId).catch(() => null);
    if (!agent?.executable || !run.worktreePath) return;
    const cwd = existsSync(run.worktreePath) ? run.worktreePath : this.ctx.root;
    const outcome = await adapter.readBack({
      executable: agent.executable,
      cwd,
      env: { ...agentEnv(run.id, cwd), ...adapter.env },
      sessionId: active.parser.sessionId ?? run.sessionId,
      sinceMs: run.parentRunId && run.startedAt ? Date.parse(run.startedAt) - 250 : null,
      parser: active.parser,
    });
    if (outcome === 'skipped') return;
    const { inputTokens, outputTokens } = active.parser.usage();
    const unknown = inputTokens === null && outputTokens === null;
    if (outcome === 'unreadable' || outcome === 'unparsable') {
      const action = outcome === 'unreadable' ? 'read' : 'parsed';
      const counts = unknown ? 'unknown' : 'from its output only';
      this.status(run.id, `${agent.spec.label}’s session record could not be ${action}; token counts are ${counts}`);
    } else if (unknown) {
      this.status(run.id, `${agent.spec.label}’s token counts are unknown`);
    }
  }

  private async commitLeftovers(run: Run): Promise<boolean> {
    const wt = run.worktreePath!;
    const repo = await repositoryPaths(wt);
    const lock = repo ? join(repo.gitDir, 'index.lock') : null;
    if (lock && existsSync(lock)) rmSync(lock, { force: true });
    const status = await gitOk(wt, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (!status) return false;
    const key = repo?.commonDir ?? wt;
    await withRepoLock(key, async () => {
      await gitRetry(wt, ['add', '-A']);
      const identity = await commitIdentityEnv(wt);
      await gitRetry(wt, [...SAKUBAN_COMMIT_CONFIG, 'commit', '--no-verify', '--quiet', '-F', '-'], { input: leftoversMessage(run), env: identity });
    });
    return true;
  }

  private async measure(run: Run, summary: string | null): Promise<RunOutcome | null> {
    if (!run.baseCommit) return null;
    const repo = await repositoryPaths(this.ctx.root);
    if (!repo) return null;
    const spec = specRepoPath(this.ctx, repo);
    const wt = this.worktreeAt(run);
    let head: string | null = null;
    if (wt) head = (await git(wt, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).stdout.trim() || null;
    if (!head && run.branch) head = (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).stdout.trim() || null;
    if (!head) return { summary, commits: [], files: [], specFiles: [], added: 0, removed: 0, headCommit: null };

    const descends = (await git(repo.toplevel, ['merge-base', '--is-ancestor', run.baseCommit, head])).code === 0;
    if (!descends) this.status(run.id, 'The run’s branch no longer starts from its base commit; its diff may include unrelated changes', true);

    const all = await diffFiles(repo.toplevel, run.baseCommit, head, []);
    const files = all.filter((f) => !inSpec(f, spec));
    const specFiles = all.filter((f) => inSpec(f, spec));
    const log = await gitOk(repo.toplevel, ['log', '--format=%H%x1f%s%x1e', `${run.baseCommit}..${head}`]);
    const commits = log
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [sha, ...subject] = entry.split('\x1f');
        return { sha, subject: subject.join('\x1f') };
      });
    return {
      summary,
      commits,
      files,
      specFiles,
      added: files.reduce((n, f) => n + f.added, 0),
      removed: files.reduce((n, f) => n + f.removed, 0),
      headCommit: head,
    };
  }

  private async recover(): Promise<void> {
    this.store.load();
    const runs = this.store.all();
    if (runs.length > 0) this.prefix = (await repositoryPaths(this.ctx.root).catch(() => null))?.prefix ?? this.prefix;
    for (const run of runs) {
      if (this.lives.has(run.id)) continue;
      try {
        await this.settleScripts(run);
        if (run.status === 'running' || (run.status === 'queued' && this.store.readProc(run.id) !== null)) {
          await this.recoverRunning(run);
        } else if (run.status === 'queued') {
          await this.finishUnstarted(run, { status: 'failed', endReason: 'interrupted', error: 'Sakuban stopped before this run started. Start it again.' });
        }
      } catch (error) {
        this.lives.get(run.id)?.actor.stop();
        this.active.delete(run.id);
        this.abandon(run.id, `This run could not be picked up after Sakuban restarted: ${(error as Error).message}`, error);
      }
    }
    this.pump();
  }

  private async settleScripts(run: Run): Promise<void> {
    const proc = this.store.readScriptProc(run.id);
    if (proc) {
      await this.stopLeftBehind(proc.pid, proc.startTime);
      this.store.removeScriptProc(run.id);
    }
    let changed = false;
    for (const kind of ['setup', 'check'] as const) {
      const script = run[kind];
      if (!script || script.finishedAt !== null) continue;
      let result: ScriptResult = { ...script, finishedAt: now(), passed: false, error: 'Sakuban stopped while it was running' };
      if (kind === 'check') result = await this.undoCheck(run, result);
      run[kind] = result;
      changed = true;
    }
    if (changed) {
      this.keep(run);
    }
  }

  private async stopLeftBehind(pid: number, startTime: string | null): Promise<void> {
    const leader = processAlive(pid, null);
    if (leader && !processAlive(pid, startTime)) return;
    if (!leader && !groupAlive(pid)) return;
    signalGroup(pid, 'SIGTERM');
    const deadline = Date.now() + this.killGraceMs;
    while (Date.now() < deadline && groupAlive(pid)) await pause(50).done;
    if (groupAlive(pid)) signalGroup(pid, 'SIGKILL');
    const end = Date.now() + 2000;
    while (Date.now() < end && groupAlive(pid)) await pause(50).done;
  }

  private async recoverRunning(run: Run): Promise<void> {
    const proc = this.store.readProc(run.id);
    if (run.status === 'queued' && proc) {
      run.status = 'running';
      run.startedAt ??= proc.spawnedAt;
      this.keep(run);
    }
    const parser = createParser(this.parserKind(run.agentId));
    const paths = this.store.paths(run.id);
    const seen = replayLines(paths.stdout, proc ? proc.stdoutOffset : null, (line) => parser.feed(line));
    const stdoutOffset = proc ? proc.stdoutOffset : seen;
    const stderrOffset = proc ? proc.stderrOffset : existsSync(paths.stderr) ? fstatSize(paths.stderr) : 0;
    const started = run.startedAt ? Date.parse(run.startedAt) : Date.now();
    this.track(run.id, {
      parser,
      pid: proc?.pid ?? -1,
      startTime: proc?.startTime ?? null,
      child: null,
      stdoutOffset,
      stderrOffset,
      deadline: started + this.ctx.user.runTimeoutMinutes * 60_000,
    });
    if (proc && processAlive(proc.pid, proc.startTime)) {
      this.status(run.id, 'Sakuban restarted; following this run again');
      this.begin(run.id, 'running');
    } else {
      await this.begin(run.id, 'exited').ended;
    }
  }

  async cont(id: unknown): Promise<Run> {
    return this.nextFrom(id, 'continue');
  }

  private async continueFrom(repo: RepoInfo, parent: Run): Promise<Run> {
    if (isActive(parent)) throw new HttpError(409, 'This run is still in progress. Let it finish, or cancel it, before continuing it.');
    if (this.inUse(parent)) throw new HttpError(409, 'This run’s check is still running in its worktree. Let it finish, or stop it, first.');
    const child = this.store.all().find((r) => r.parentRunId === parent.id);
    if (child) throw new HttpError(409, `This run was already continued by run ${child.id}. Continue that one instead.`);
    if (!this.worktreeAt(parent)) throw new HttpError(409, 'This run’s worktree has been removed, so there is nothing to continue.');
    if (!parent.startedAt || parent.endReason === 'setup-failed' || parent.endReason === 'spawn-failed') {
      throw new HttpError(409, 'This run’s agent never started, so there is no session to continue. Start a new run instead.');
    }
    const agent = await this.resumable(parent, 'continue');
    const { section, compiled } = await this.recompiled(repo, parent);
    const drift = contextDrift(parent.contextParts, compiled.parts);
    if (compiled.revision === parent.revision || !drift) {
      throw new HttpError(
        409,
        'Nothing in the specification this run was given has changed, so there is nothing to continue with. Edit the specification first.'
      );
    }
    const note = buildContinuationNote({
      parentRunId: parent.id,
      before: this.store.compiledContext(parent.id) ?? '',
      now: compiled,
      drift,
      unfinished: unfinishedReason(parent),
    });
    const run = this.nextRun(parent, agent, 'changes', note, section, compiled);
    const what = [drift.target ? 'the target' : null, drift.context.length > 0 ? `context (${drift.context.join(', ')})` : null]
      .filter(Boolean)
      .join(' and ');
    return this.startNext(run, note, compiled.text, `Continuing run ${parent.id} because ${what} changed`);
  }

  private async requireSamePlace(parent: Run, isolation: RunIsolation['mode'] | 'off', label: string, what: 'continue' | 'resume'): Promise<void> {
    const ran = parent.isolation?.mode ?? 'off';
    if (ran !== isolation) {
      const words = { off: 'on your machine', container: 'with its tools in a container', sandbox: 'in a sandbox' };
      throw new HttpError(409, `This run ran ${words[ran]}, and ${label} is now set to run ${words[isolation]}, so it cannot ${what} this run. Start a new run instead.`);
    }
    if (parent.isolation && !(await this.places.placeExists(this.ctx, parent.isolation))) {
      throw new HttpError(409, `This run’s ${parent.isolation.mode} has been removed, so there is nothing to ${what}.`);
    }
  }

  private childOf(parent: Run, id: string, continuation: 'changes' | 'resume'): Run {
    return {
      ...parent,
      id,
      parentRunId: parent.id,
      continuation,
      resolvedModel: null,
      command: [],
      status: 'queued',
      endReason: null,
      agentEnding: null,
      createdAt: now(),
      startedAt: null,
      agentExitedAt: null,
      finishedAt: null,
      resetsAt: null,
      setup: null,
      check: null,
      worktreeRemoved: false,
      usage: emptyUsage(),
      outcome: null,
      verdict: null,
      appliedAt: null,
      error: null,
      exitCode: null,
    };
  }

  async resume(id: unknown): Promise<Run> {
    return this.nextFrom(id, 'resume');
  }

  private async resumeFrom(repo: RepoInfo, parent: Run): Promise<Run> {
    if (isActive(parent)) throw new HttpError(409, 'This run is still in progress.');
    if (this.inUse(parent)) throw new HttpError(409, 'This run’s check is still running in its worktree. Let it finish, or stop it, first.');
    const unfinished = unfinishedReason(parent);
    if (!unfinished) throw new HttpError(409, 'This run finished, so there is nothing to resume. Change the specification to continue it.');
    if (!parent.startedAt || parent.endReason === 'setup-failed' || parent.endReason === 'spawn-failed') {
      throw new HttpError(409, 'This run’s agent never started, so there is no session to resume. Start a new run instead.');
    }
    const child = this.store.all().find((r) => r.parentRunId === parent.id);
    if (child) throw new HttpError(409, `This run was already continued by run ${child.id}. Resume or continue that one instead.`);
    if (!this.worktreeAt(parent)) throw new HttpError(409, 'This run’s worktree has been removed, so there is nothing to resume.');
    const agent = await this.resumable(parent, 'resume');
    const { compiled } = await this.recompiled(repo, parent);
    if (compiled.revision !== parent.revision && contextDrift(parent.contextParts, compiled.parts)) {
      throw new HttpError(409, 'The specification has changed since this run started. Continue it instead, so the agent is given the change.');
    }
    const note = buildResumeNote({ parentRunId: parent.id, targetRef: compiled.targetRef, scope: parent.scope, revision: parent.revision, unfinished });
    const run = this.nextRun(parent, agent, 'resume', note, null, null);
    return this.startNext(run, note, this.store.compiledContext(parent.id) ?? compiled.text, `Resuming run ${parent.id}, which did not finish: ${unfinished}`);
  }

  private async nextFrom(id: unknown, how: 'continue' | 'resume'): Promise<Run> {
    const repo = await this.requireRepo();
    const parent = this.store.require(id);
    if (this.continuing.has(parent.id)) throw new HttpError(409, 'This run is already being continued.');
    this.continuing.add(parent.id);
    try {
      return how === 'continue' ? await this.continueFrom(repo, parent) : await this.resumeFrom(repo, parent);
    } finally {
      this.continuing.delete(parent.id);
    }
  }

  private async resumable(parent: Run, what: 'continue' | 'resume'): Promise<Awaited<ReturnType<typeof getAgent>>> {
    const verb = what === 'continue' ? 'continued' : 'resumed';
    if (!parent.sessionId) throw new HttpError(409, `The agent did not report a session for this run, so it cannot be ${verb}.`);
    if (parent.sessionSaved === false) throw new HttpError(409, `The agent never saved a session for this run, so it cannot be ${verb}.`);
    if (!SESSION_ID_RE.test(parent.sessionId)) throw new HttpError(409, 'The session this run reported cannot be resumed.');
    const agent = await getAgent(this.ctx, parent.agentId).catch(() => null);
    if (!agent) throw new HttpError(409, `${parent.agentLabel} is no longer configured.`);
    if (!agent.spec.adapter.capabilities.resumeSession) throw new HttpError(409, `${agent.info.label} cannot resume a session, so its runs cannot be ${verb}.`);
    if (!agent.info.available) throw new HttpError(409, `${agent.info.label} is not available: ${agent.info.reason ?? ''}`.trim());
    if (this.store.all().some((r) => r.sessionId === parent.sessionId && isActive(r))) {
      throw new HttpError(409, 'Another run is using this agent session.');
    }
    await this.requireSamePlace(parent, agent.spec.isolation, agent.info.label, what);
    return agent;
  }

  private async recompiled(
    repo: RepoInfo,
    parent: Run
  ): Promise<{ section: { id: string; title: string }; compiled: NonNullable<ReturnType<typeof compileContext>> }> {
    const snapshot = await this.snapshot(repo, false);
    const ws = workspaceOf(this.ctx, snapshot.files);
    const section = resolveStoredRef(ws, parent.sectionRef);
    if (!section) throw new HttpError(409, 'The section this run implemented is no longer in the specification.');
    const compiled = compileContext(ws, section.ref, parent.scope, { specDir: this.ctx.specDir })!;
    return { section, compiled };
  }

  private nextRun(
    parent: Run,
    agent: Awaited<ReturnType<typeof getAgent>>,
    continuation: 'changes' | 'resume',
    note: string,
    section: { id: string; title: string } | null,
    compiled: NonNullable<ReturnType<typeof compileContext>> | null
  ): Run {
    return {
      ...this.childOf(parent, newRunId(), continuation),
      model: validateModel(parent.model),
      effort: validateEffort(agent.spec, parent.effort),
      ...(section && compiled
        ? { sectionRef: compiled.targetRef, sectionTitle: section.title, coveredRefs: compiled.coveredRefs, revision: compiled.revision, contextParts: compiled.parts }
        : {}),
      agentLabel: agent.info.label,
      agentVersion: agent.info.version,
      contextChars: note.length,
      contextTokensEstimate: Math.ceil(note.length / 4),
    };
  }

  private startNext(run: Run, note: string, compiled: string, said: string): Run {
    this.store.writeText(run.id, 'context', note);
    this.store.writeText(run.id, 'compiled', compiled);
    this.store.save(run);
    this.status(run.id, said);
    this.publish(run);
    this.begin(run.id, 'waiting');
    this.pump();
    return this.store.get(run.id)!;
  }

  private async headOf(repo: RepoPaths, run: Run): Promise<string | null> {
    if (run.outcome?.headCommit) return run.outcome.headCommit;
    if (!run.branch) return null;
    return (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).stdout.trim() || null;
  }

  async applyCode(id: unknown): Promise<{ run: Run; files: number; branch: string | null }> {
    const repo = await this.requireRepo();
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'This run is still in progress.');
    const head = await this.headOf(repo, run);
    if (!run.baseCommit || !head) throw new HttpError(409, 'This run has no commits to apply.');
    const outsideSpec = [`:(top,exclude,literal)${specRepoPath(this.ctx, repo)}`];
    const files = await diffFiles(repo.toplevel, run.baseCommit, head, outsideSpec);
    if (files.length === 0) throw new HttpError(409, 'This run changed nothing outside the specification.');

    const dir = mkdtempSync(join(tmpdir(), 'sakuban-apply-'));
    const patch = join(dir, 'run.patch');
    try {
      await withRepoLock(repo.commonDir, async () => {
        await gitOk(repo.toplevel, ['diff', ...DIFF_FLAGS, '--binary', '--full-index', `--output=${patch}`, run.baseCommit!, head, '--', ...outsideSpec]);
        const applied = await git(repo.toplevel, ['apply', '--index', '--whitespace=nowarn', patch]);
        if (applied.code !== 0) {
          const why = applied.stderr
            .split('\n')
            .map((line) => line.replace(/^error: /, '').trim())
            .filter(Boolean)
            .slice(0, 3)
            .join('; ');
          const message = `The run’s changes do not apply to your checkout as it stands, so nothing was changed (${why || 'git gave no reason'}). Commit or set aside your own changes to those files, or merge the branch ${run.branch ?? ''} with git.`;
          throw new HttpError(409, message);
        }
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const branch = repo.branch;
    run.appliedAt = now();
    run.verdict = 'adopted';
    this.store.save(run);
    this.status(run.id, `Applied ${files.length} changed file${files.length === 1 ? '' : 's'} to ${branch ?? 'your checkout'}, staged for review`);
    this.publish(run);
    return { run, files: files.length, branch };
  }

  async proposals(id: unknown): Promise<{ files: ProposalFile[] }> {
    const run = this.get(id);
    const repo = await repositoryPaths(this.ctx.root);
    const changed = run.outcome?.specFiles ?? [];
    if (!repo || !run.baseCommit || changed.length === 0) return { files: [] };
    const head = await this.headOf(repo, run);
    if (!head) return { files: [] };
    const spec = specRepoPath(this.ctx, repo);
    const chapterPath = (path: string) => (path.startsWith(`${spec}/`) && /\.md$/i.test(path) && !/[\n\0]/.test(path) ? path.slice(spec.length + 1) : null);

    const wanted: Array<{ path: string; base: string | null; proposed: string | null }> = [];
    const want = (path: string | null, base: string | null, proposed: string | null) => {
      if (path !== null) wanted.push({ path, base, proposed });
    };
    for (const file of changed) {
      if (file.binary) continue;
      const at = (commit: string, path: string) => `${commit}:${path}`;
      if (file.status === 'renamed' && file.oldPath) {
        want(chapterPath(file.oldPath), at(run.baseCommit, file.oldPath), null);
        want(chapterPath(file.path), null, at(head, file.path));
      } else {
        want(chapterPath(file.path), file.status === 'added' ? null : at(run.baseCommit, file.path), file.status === 'deleted' ? null : at(head, file.path));
      }
    }
    const blobs = await readBlobs(repo.toplevel, wanted.flatMap((w) => [w.base, w.proposed]).filter((s): s is string => s !== null));
    let next = 0;
    return {
      files: wanted.map((w) => ({
        path: w.path,
        base: w.base === null ? null : (blobs[next++] ?? null),
        proposed: w.proposed === null ? null : (blobs[next++] ?? null),
      })),
    };
  }

  async decideProposal(id: unknown, body: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    const { key, decision } = (body ?? {}) as { key?: unknown; decision?: unknown };
    if (typeof key !== 'string' || key === '' || key.length > 1000) throw new HttpError(400, 'key must name a proposal');
    if (decision !== null && decision !== 'accepted' && decision !== 'declined') {
      throw new HttpError(400, 'decision must be "accepted", "declined" or null');
    }
    const kept = Object.entries(run.proposalDecisions ?? {}).filter(([other]) => other !== key);
    if (decision !== null) kept.push([key, decision]);
    if (kept.length > 5000) throw new HttpError(400, 'Too many decisions are recorded for this run');
    run.proposalDecisions = Object.fromEntries(kept);
    this.keep(run);
    return run;
  }

  async setVerdict(id: unknown, body: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    const verdict = (body as { verdict?: unknown } | null)?.verdict ?? null;
    if (verdict !== null && verdict !== 'adopted' && verdict !== 'rejected') {
      throw new HttpError(400, 'verdict must be "adopted", "rejected" or null');
    }
    run.verdict = verdict;
    this.keep(run);
    return run;
  }

  async removeWorktree(id: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'The run is still in progress. Cancel it first.');
    if (this.inUse(run)) throw new HttpError(409, 'The run’s check is still running in the worktree. Stop it first.');
    if (this.collecting.has(run.id)) throw new HttpError(409, 'The run’s work is being brought out. Wait for that to finish.');
    if (run.worktreeRemoved || !run.worktreePath) {
      if (run.isolation) {
        await this.places.removePlace(this.ctx, run.isolation);
        run.isolation = null;
        this.keep(run);
      }
      return run;
    }
    const sharing = this.store.all().filter((r) => r.worktreePath === run.worktreePath);
    if (sharing.some((r) => this.inUse(r))) throw new HttpError(409, 'A continuation of this run is still using the worktree.');
    if (run.isolation) {
      await this.places.removePlace(this.ctx, run.isolation);
      for (const r of sharing) r.isolation = null;
    }
    await this.dropWorktree(run.worktreePath);
    for (const r of sharing) {
      r.worktreeRemoved = true;
      this.keep(r);
    }
    return this.store.get(run.id)!;
  }

  private async dropWorktree(path: string, known?: RepoPaths | null): Promise<void> {
    const repo = known === undefined ? await repositoryPaths(this.ctx.root) : known;
    if (!repo) {
      rmSync(path, { recursive: true, force: true });
      return;
    }
    await withRepoLock(repo.commonDir, async () => {
      if (existsSync(path)) {
        const result = await git(repo.toplevel, ['worktree', 'remove', '--force', '--', path]);
        if (result.code !== 0 && existsSync(path)) rmSync(path, { recursive: true, force: true });
      }
      await git(repo.toplevel, ['worktree', 'prune']);
    });
  }

  async deleteRun(id: unknown): Promise<{ ok: true }> {
    await this.requireOwner();
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'The run is still in progress. Cancel it before deleting it.');
    if (this.inUse(run)) throw new HttpError(409, 'The run’s check is still running in the worktree. Stop it before deleting the run.');
    if (this.collecting.has(run.id)) throw new HttpError(409, 'The run’s work is being brought out. Wait for that to finish.');
    const shared = this.store.all().some((r) => r.id !== run.id && r.branch !== null && r.branch === run.branch);
    if (!shared) {
      let repo = await repositoryPaths(this.ctx.root);
      let gitMissing = false;
      if (repo && run.branch) {
        let listed: WorktreeInfo[] = [];
        try {
          listed = await this.worktrees(repo);
        } catch (error) {
          if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
          gitMissing = true;
          repo = null;
        }
        const elsewhere = listed.find(
          (w) => w.branch === run.branch && (!run.worktreePath || !samePath(w.path, run.worktreePath))
        );
        if (elsewhere) {
          throw new HttpError(409, `The branch ${run.branch} is checked out in ${elsewhere.path}. Switch that checkout to another branch first.`);
        }
      }
      if (run.isolation) {
        await this.places.removePlace(this.ctx, run.isolation);
        if (!gitMissing) repo = await repositoryPaths(this.ctx.root);
      }
      if (run.worktreePath && !run.worktreeRemoved) await this.dropWorktree(run.worktreePath, repo);
      if (repo && run.branch && (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).code === 0) {
        await withRepoLock(repo.commonDir, () => gitRetry(repo.toplevel, ['branch', '-D', run.branch!]));
      }
    }
    this.store.remove(run.id);
    this.ctx.bus.publish({ type: 'run-removed', id: run.id });
    return { ok: true };
  }

  async renameChapter(from: string, to: string): Promise<void> {
    if (!this.owner) return;
    const fromKey = chapterKeyOf(from);
    const toKey = chapterKeyOf(to);
    const swap = (ref: string) => (ref === fromKey ? toKey : ref.startsWith(`${fromKey}#`) ? `${toKey}${ref.slice(fromKey.length)}` : ref);
    for (const run of this.store.all()) {
      const sectionRef = swap(run.sectionRef);
      const coveredRefs = run.coveredRefs.map(swap);
      const contextParts = run.contextParts.map((p) => ({ ...p, ref: swap(p.ref) }));
      const changed =
        sectionRef !== run.sectionRef ||
        coveredRefs.some((r, i) => r !== run.coveredRefs[i]) ||
        contextParts.some((p, i) => p.ref !== run.contextParts[i].ref);
      if (!changed) continue;
      Object.assign(run, { sectionRef, coveredRefs, contextParts });
      this.keep(run);
    }
  }

  async diff(id: unknown, query: { path?: unknown; scope?: unknown; against?: unknown }): Promise<RunDiff> {
    const run = this.get(id);
    const against = query.against === undefined ? null : this.get(query.against);
    if (against && (isActive(run) || isActive(against))) {
      throw new HttpError(409, 'A run still in progress cannot be compared with another directly.');
    }
    const scope = query.scope ?? 'all';
    if (scope !== 'all' && scope !== 'code' && scope !== 'spec') throw new HttpError(400, 'scope must be code, spec or all');
    const path = validateRepoPath(query.path);
    const repo = await repositoryPaths(this.ctx.root);
    const unavailable = (): RunDiff => {
      if (against) throw new HttpError(409, 'One of these runs has no result to compare.');
      return { diff: '', files: [] };
    };
    if (!repo) return unavailable();
    const base = against ? await this.headOf(repo, against) : run.baseCommit;
    if (!base) return unavailable();
    const wt = !against && isActive(run) ? this.worktreeAt(run) : null;
    const head = wt ? null : await this.headOf(repo, run);
    if (!wt && !head) return unavailable();
    const spec = specRepoPath(this.ctx, repo);

    let pathspecs: string[];
    if (path) {
      const underSpec = path.startsWith(`${spec}/`);
      if ((scope === 'code' && underSpec) || (scope === 'spec' && !underSpec)) return { diff: '', files: [] };
      pathspecs = [`:(top,literal)${path}`];
    } else if (scope === 'code') {
      pathspecs = [`:(top,exclude,literal)${spec}`];
    } else if (scope === 'spec') {
      pathspecs = [`:(top,literal)${spec}`];
    } else {
      pathspecs = [];
    }

    const range = head ? [base, head] : [base];
    const output = await gitOk(wt ?? repo.toplevel, [
      'diff',
      ...DIFF_FLAGS,
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--raw',
      '-z',
      '--numstat',
      '-z',
      '--patch',
      ...range,
      '--',
      ...pathspecs,
    ]);
    const { diff, files } = parseDiffBundle(output);
    return { diff: diff ? `${diff}\n` : '', files };
  }

  async worktrees(known?: RepoPaths): Promise<WorktreeInfo[]> {
    const repo = known === undefined ? await repositoryPaths(this.ctx.root) : known;
    if (!repo) return [];
    const out = await gitOk(repo.toplevel, ['worktree', 'list', '--porcelain', '-z']);
    const list: WorktreeInfo[] = [];
    let current: WorktreeInfo | null = null;
    for (const token of out.split('\0')) {
      if (token === '') {
        if (current) list.push(current);
        current = null;
        continue;
      }
      const space = token.indexOf(' ');
      const key = space === -1 ? token : token.slice(0, space);
      const value = space === -1 ? '' : token.slice(space + 1);
      if (key === 'worktree') current = { path: value, branch: null, head: null, runId: null, isMain: list.length === 0 };
      else if (!current) continue;
      else if (key === 'HEAD') current.head = value;
      else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '');
    }
    if (current) list.push(current);
    const runRoot = realOrSame(this.ctx.worktreeDir);
    for (const w of list) {
      const rel = relative(runRoot, realOrSame(w.path));
      if (rel && !rel.startsWith('..') && !rel.includes(sep) && /^\d{8}-\d{9}-[0-9a-z]{6}$/.test(rel)) w.runId = rel;
    }
    return list;
  }
}

function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function samePath(a: string, b: string): boolean {
  return realOrSame(a) === realOrSame(b);
}

function fstatSize(file: string): number {
  const fd = openSync(file, 'r');
  try {
    return fstatSync(fd).size;
  } finally {
    closeSync(fd);
  }
}


export async function createRunEngine(ctx: ServerContext, options: EngineOptions = {}): Promise<RunEngine> {
  const engine = new RunEngine(ctx, options);
  await engine.init();
  return engine;
}
