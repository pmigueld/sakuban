/**
 * Starts, follows, stops and records runs.
 *
 * Process model: each agent is started detached, as the leader of its own process group, through a
 * tiny wrapper that records its exit code. Its input comes from a file and its output goes to files,
 * which this engine tails. A Sakuban restart therefore never stops a run: on startup a run whose
 * process is still alive is followed again, and one whose process is gone is finalised.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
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
  RunEndReason,
  RunEvent,
  RunIsolation,
  RunOutcome,
  RunScope,
  RunStatus,
  RunTarget,
  ScriptResult,
  SpecFileData,
  WorktreeInfo,
} from '../../src/core/types.ts';
import { emptyUsage } from '../../src/core/types.ts';
import { buildWorkspace, resolveStoredRef } from '../../src/core/workspace.ts';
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
  git,
  gitOk,
  gitRetry,
  readBlobs,
  repoInfo,
  specRepoPath,
  withRepoLock,
  type RepoInfo,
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
import { collectPlace, makePlace, placeExists, placeName, preparePlace, removePlace, stopPlace, type PlaceLaunch } from './places.ts';

/** How isolated runs' places are made, used and removed: Docker and Docker Sandboxes, or a test's stand-in. */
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
import { RunStore, assertRunId, newRunId, type ExitInfo } from './store.ts';

const WRAPPER = resolve(import.meta.dirname, 'wrapper.mjs');
const STDERR_EVENT_LIMIT = 400;
/** What a server that only reads runs answers when asked to change one, see spec/05-server.md#run-mode. */
export const READ_ONLY_REASON =
  'This copy of Sakuban shows runs but does not start or change them. Agents run from the desktop app, or from a server started with --runs.';
const SESSION_ID_RE = /^[A-Za-z0-9_][\w.:-]{0,199}$/;

export interface EngineOptions {
  /** How often output files are read and processes checked. */
  pollMs?: number;
  /** Time between asking a run to stop and killing it. */
  killGraceMs?: number;
  /**
   * The command that starts the agent wrapper; the exit file and the agent's command line are
   * appended to it. Defaults to this Node running `wrapper.mjs`. The desktop helper is a single
   * executable with no script on disk beside it, so it names itself in wrapper mode instead.
   */
  wrapper?: string[];
  /** Replaces how isolated runs' places are handled; for tests, which cannot assume Docker. */
  places?: Partial<PlaceOps>;
}

/** What following a run's process needs: where it is and how far its output has been read. */
interface Active {
  id: string;
  parser: AgentParser;
  pid: number;
  startTime: string | null;
  /** Set when this server started the process; null after a restart. */
  child: ChildProcess | null;
  exited: ExitInfo | null;
  stdoutOffset: number;
  stderrOffset: number;
  stdoutRest: Buffer;
  stderrRest: Buffer;
  stderrEvents: number;
  deadline: number;
  /** When the process behind `pid` was last confirmed to be the one this run started. */
  identityCheckedAt: number;
  lastSaved: number;
  dirty: boolean;
}

/** A run this server has taken up, see `lifecycle.ts`. */
interface Life {
  actor: Lifecycle;
  /** Resolves once the run has ended, or this server has stopped following it. */
  ended: Promise<void>;
}

/** Why an agent was not started, in words meant for the author. */
class LaunchRefused extends Error {}

function pause(ms: number): { done: Promise<void>; cancel: () => void } {
  let timer: NodeJS.Timeout;
  const done = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  return { done, cancel: () => clearTimeout(timer) };
}

export const isActive = (run: Pick<Run, 'status'>) => run.status === 'queued' || run.status === 'running';

// ───────────────────────────── Processes ─────────────────────────────

/**
 * Start time of a process as `ps` reports it, used to tell it apart from a later one with the same
 * pid. `ps` words the time in the caller's language and time zone, so both are fixed: a server
 * started from another shell must read the same text.
 */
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
    // A time recorded before the wording was fixed is in that server's own language and time zone.
    if (now !== null && now !== startTime && processStartTime(pid, false) !== startTime) return false;
  }
  return true;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/** Whether anything is left in the process group `pid` leads. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readFrom(file: string, offset: number): Buffer {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return Buffer.alloc(0);
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= offset) return Buffer.alloc(0);
    const buffer = Buffer.alloc(size - offset);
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

function splitLines(rest: Buffer, chunk: Buffer): { lines: string[]; rest: Buffer; consumed: number } {
  const data = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 10) {
      lines.push(data.subarray(start, i).toString('utf8').replace(/\r$/, ''));
      start = i + 1;
    }
  }
  return { lines, rest: data.subarray(start), consumed: start };
}

/** Feeds `onLine` the lines of `file` up to byte `end`, a chunk at a time. Returns the bytes read. */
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
    let rest: Buffer = Buffer.alloc(0);
    let offset = 0;
    while (offset < limit) {
      const n = readSync(fd, chunk, 0, Math.min(chunk.length, limit - offset), offset);
      if (n === 0) break;
      offset += n;
      const split = splitLines(rest, chunk.subarray(0, n));
      for (const line of split.lines) onLine(line);
      rest = Buffer.from(split.rest); // a copy: `chunk` is reused
    }
    if (rest.length > 0) onLine(rest.toString('utf8').replace(/\r$/, ''));
    return offset;
  } finally {
    closeSync(fd);
  }
}

/** The last few lines of a file, reading only its end. */
function lastLines(file: string, count: number): string {
  if (!existsSync(file)) return '';
  const size = fstatSize(file);
  return readFrom(file, Math.max(0, size - 8192)).toString('utf8').trim().split('\n').slice(-count).join('\n');
}

function now(): string {
  return new Date().toISOString();
}

/** When a file was last written, or null. */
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

/** One line for a run's log about how its setup or check command ended. */
function describeScript(label: string, result: ScriptResult): string {
  const took = result.finishedAt ? ` in ${seconds(Date.parse(result.finishedAt) - Date.parse(result.startedAt))}` : '';
  if (result.passed) return `${label} passed${took}`;
  if (result.error) return `${label} failed: ${result.error}`;
  return `${label} failed${took}: it exited with ${result.signal ? `signal ${result.signal}` : `code ${result.exitCode}`}`;
}

// ───────────────────────────── Diffs ─────────────────────────────

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M'];

/** Changed files between `base` and `head` (or the working tree when head is null). */
export async function diffFiles(cwd: string, base: string, head: string | null, pathspecs: string[]): Promise<FileChange[]> {
  const range = head ? [base, head] : [base];
  const [numstat, names] = await Promise.all([
    gitOk(cwd, ['diff', ...DIFF_FLAGS, '--numstat', '-z', ...range, '--', ...pathspecs]),
    gitOk(cwd, ['diff', ...DIFF_FLAGS, '--name-status', '-z', ...range, '--', ...pathspecs]),
  ]);

  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const n = numstat.split('\0');
  for (let i = 0; i < n.length; i++) {
    const record = n[i];
    if (!record) continue;
    const [added, removed, path] = record.split('\t');
    let target = path;
    if (path === '') {
      // Rename: the old and new paths follow as separate entries.
      i += 2;
      target = n[i];
    }
    if (target === undefined) continue;
    const binary = added === '-' && removed === '-';
    counts.set(target, { added: binary ? 0 : Number(added) || 0, removed: binary ? 0 : Number(removed) || 0, binary });
  }

  const files: FileChange[] = [];
  const t = names.split('\0');
  for (let i = 0; i < t.length; i++) {
    const code = t[i];
    if (!code) continue;
    let path = t[++i];
    let oldPath: string | undefined;
    if (code.startsWith('R') || code.startsWith('C')) {
      oldPath = path;
      path = t[++i];
    }
    if (path === undefined) break;
    const status: FileChange['status'] =
      code.startsWith('A') || code.startsWith('C') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
    const c = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    files.push({ path, ...(oldPath && code.startsWith('R') ? { oldPath } : {}), status, added: c.added, removed: c.removed, binary: c.binary });
  }
  return files;
}

function inSpec(file: FileChange, specPath: string): boolean {
  const prefix = `${specPath}/`;
  return file.path.startsWith(prefix) || (file.status === 'deleted' && file.path.startsWith(prefix));
}

/** Validates a repository-relative path from a request. */
export function validateRepoPath(input: unknown): string | null {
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

// ───────────────────────────── Engine ─────────────────────────────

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
  /** The processes being followed, by run. */
  private readonly active = new Map<string, Active>();
  /**
   * Every run this server has taken up and that has not ended yet. A run is only ever started
   * through its lifecycle, and a lifecycle only begins for a run the author asked for while this
   * server was up, so a record on disk cannot start an agent, and a run is not started in a
   * half-made worktree.
   */
  private readonly lives = new Map<string, Life>();
  /**
   * The setup and check commands running now, by run: each settles once its command is gone and,
   * for a check, its changes are undone and its result recorded.
   */
  private readonly commands = new Map<string, Promise<void>>();
  /**
   * The places still being made, by run. Making one outlives the request that asked for it, so
   * close waits for them before letting go of the workspace, as it does for its commands: a
   * volume seed or a sandbox is never still being written when another server takes over.
   */
  private readonly making = new Map<string, Promise<void>>();
  /**
   * The launches still being readied, and the finished runs still being collected or wound up, by
   * run. Each holds a place open — a container or sandbox is being started, stopped, read or
   * removed — so close waits for them as it waits for `making`: a successor server must never
   * collect from, or remove, a place the server before it is still using.
   */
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
  /** Set while the runs the last server left are being picked up. */
  private takeover: Promise<void> | null = null;
  /** Runs with a continuation being prepared, so a second request for the same run is refused. */
  private readonly continuing = new Set<string>();
  /**
   * Where the workspace sits inside its repository, as `repoInfo` says: a run's agent and commands
   * work in that folder of its worktree. Read whenever the repository is, so a command can be
   * started the moment its phase begins.
   */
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

  /**
   * Stops following runs. Agents keep running and the next server picks them up. A setup or check
   * command, a place still being made, a launch still being readied and a run still being
   * collected or wound up are all waited for, and the workspace is let go only once they are done:
   * the next server never tidies a worktree, a volume or a sandbox something is still writing in,
   * and never collects from a place this one is still using. Settles then.
   */
  close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    const finishing = [...this.commands.values(), ...this.making.values(), ...this.launching.values(), ...this.collecting.values()];
    // Stopping a lifecycle drops its pending kill, stops its command, and lets whoever is waiting on the run go.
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

  // ── Lock: one server manages the runs of a workspace.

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
      rmSync(this.lockPath, { force: true }); // left by a server that is gone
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
    } catch {
      // Nothing to release.
    }
  }

  private notOwnerReason(): string {
    if (this.ctx.runMode === 'read-only') return READ_ONLY_REASON;
    const pid = this.holder?.pid;
    return `Another Sakuban server${pid ? ` (process ${pid})` : ''} is managing runs for this workspace. Use that one, or stop it first.`;
  }

  /**
   * Makes this the server that manages the workspace's runs, if no other one is, and picks up what
   * the last one left. Whoever asks while that is under way waits for it, so no request ever acts
   * on runs that are only half picked up.
   */
  private async own(): Promise<boolean> {
    // A server that only reads runs never takes them up: it neither starts nor follows nor changes one.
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

  // ── Availability.

  async availability(): Promise<{ available: boolean; reason: string | null }> {
    if (!(await this.own())) return { available: false, reason: this.notOwnerReason() };
    const repo = await repoInfo(this.ctx.root);
    return this.repoProblem(repo) ?? { available: true, reason: null };
  }

  private repoProblem(repo: RepoInfo | null): { available: false; reason: string } | null {
    if (!repo) {
      return {
        available: false,
        reason: 'This folder is not a git repository, so runs cannot start. Run `git init` here and make a first commit.',
      };
    }
    if (!repo.head) {
      return { available: false, reason: 'This repository has no commits yet. Make a first commit, then runs can start.' };
    }
    if (repo.operation) {
      return {
        available: false,
        reason: `A ${repo.operation} is in progress in this repository. Finish it or abort it (\`git ${repo.operation} --continue\` or \`--abort\`), then runs can start.`,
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

  /** The folder of a run's worktree its agent and commands work in, when the worktree is there. */
  private workdir(run: Run): string | null {
    if (!run.worktreePath || run.worktreeRemoved) return null;
    const dir = join(run.worktreePath, this.prefix);
    return existsSync(dir) ? dir : null;
  }

  /**
   * Whether a run still has work going on in its worktree: its agent, or a setup or check command.
   * Its worktree must then not be removed, nor handed to a continuation.
   */
  private inUse(run: Run): boolean {
    return isActive(run) || this.lives.has(run.id);
  }

  // ── Reading.

  list(): Run[] {
    if (!this.owner) this.store.load(); // another server writes the records
    return this.store.list();
  }

  get(id: unknown): Run {
    if (!this.owner) this.store.load();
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

  // ── Snapshot: the author's specification, without touching their index or files.

  private async snapshot(repo: RepoInfo, commit: boolean): Promise<Snapshot> {
    const top = repo.toplevel;
    const spec = specRepoPath(this.ctx, repo);
    return withRepoLock(repo.commonDir, async () => {
      const head = await gitOk(top, ['rev-parse', '--verify', 'HEAD^{commit}']);
      const branch = await git(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const status = await gitOk(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', `:(top,literal)${spec}`]);
      let base = head;
      let tree = await gitOk(top, ['rev-parse', `${head}^{tree}`]);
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
      return { startCommit: head, startBranch: branch.code === 0 ? branch.stdout.trim() : null, baseCommit: base, files };
    });
  }

  /** The chapters in a tree, as the workspace lists them: `.md` files, hidden names skipped. */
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

  // ── Starting.

  private async branchName(top: string, sectionId: string, runId: string): Promise<string> {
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
    const exists = async (ref: string) => (await git(top, ['rev-parse', '--verify', '--quiet', ref])).code === 0;
    // A branch named `sakuban` makes every `sakuban/...` name impossible.
    const namespace = !(await exists('refs/heads/sakuban')) ? 'sakuban/' : !(await exists('refs/heads/sakuban-runs')) ? 'sakuban-runs/' : 'sakuban-run-';
    const name = `${namespace}${slug}-${runId}`;
    if ((await git(top, ['check-ref-format', '--branch', name])).code === 0) return name;
    return `${namespace}run-${runId}`;
  }

  private publish(run: Run): void {
    this.ctx.bus.publish({ type: 'run', run });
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

    // Every target is checked before anything is written.
    const targets = [];
    for (const raw of rawTargets as RunTarget[]) {
      if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Each target needs an agentId');
      const agent = await getAgent(this.ctx, raw.agentId);
      if (!agent.info.available) throw new HttpError(409, `${agent.info.label} is not available: ${agent.info.reason ?? 'unknown reason'}`);
      targets.push({ agent, model: validateModel(raw.model), effort: validateEffort(agent.spec, raw.effort) });
    }

    const snapshot = await this.snapshot(repo, true);
    const ws = buildWorkspace(snapshot.files);
    const compiled = compileContext(ws, sectionRef, scope as RunScope, { specDir: this.ctx.specDir });
    if (!compiled) throw new HttpError(404, `There is no section ${sectionRef} in the specification`);
    if (expected && expected !== compiled.revision) {
      const message =
        'The specification changed after the context was shown, so the runs were not started. Review the context again and start them once more.';
      throw new HttpError(409, message, { error: message, revision: compiled.revision });
    }
    const section = ws.sectionByRef.get(compiled.targetRef)!;

    const runs: Run[] = [];
    try {
      for (const target of targets) runs.push(await this.createRun(repo, snapshot, compiled, section, scope as RunScope, target));
    } finally {
      // Also when a later target could not be created: the ones already made must not wait for ever.
      this.pump();
    }
    return runs;
  }

  /** Writes the record of a new run and makes its worktree. The agent starts when a slot is free. */
  private async createRun(
    repo: RepoInfo,
    snapshot: Snapshot,
    compiled: NonNullable<ReturnType<typeof compileContext>>,
    section: { id: string; title: string },
    scope: RunScope,
    target: { agent: Awaited<ReturnType<typeof getAgent>>; model: string | null; effort: string | null }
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
      // Sakuban picks the session id only for an agent that takes one; the others report their own.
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
      branch: await this.branchName(repo.toplevel, section.id, id),
      worktreePath: join(this.ctx.worktreeDir, id),
      worktreeRemoved: false,
      usage: emptyUsage(),
      outcome: null,
      verdict: null,
      error: null,
      exitCode: null,
    };
    this.store.writeText(id, 'context', compiled.text);
    this.store.save(run);
    this.publish(run);
    const isolation = target.agent.spec.isolation;
    // The workspace's setup command would run on the author's machine, outside an isolated run's boundary.
    const life = this.begin(id, 'preparing', this.ctx.scripts.setup !== null && isolation === 'off');
    const problem = await this.createWorktree(repo, run);
    if (problem !== null) {
      life.actor.send({ type: 'FAILED', error: problem });
      await life.ended; // so the answer already says it did not start
    } else if (this.closed || !this.owner) {
      // This server let go of the workspace while the worktree was being made. Nothing more is made
      // for the run: the next server finds it queued and records it as interrupted.
      life.actor.send({ type: 'FAILED', error: 'Sakuban stopped before this run started.' });
      await life.ended;
    } else if (isolation === 'off') {
      life.actor.send({ type: 'READY' });
    } else {
      if (this.ctx.scripts.setup || this.ctx.scripts.check) {
        this.status(id, 'The workspace’s setup and check commands are not run for an isolated run: they would run its code on your machine');
      }
      // The place is named before it is made, from the run's id alone, and kept on the record: a
      // server that stops half-way, or another one that finds this run queued, can then remove
      // whatever was made of it.
      run.isolation =
        isolation === 'container'
          ? { mode: 'container', volume: placeName(id), image: this.ctx.user.container.image }
          : { mode: 'sandbox', sandbox: placeName(id) };
      this.store.save(run);
      this.publish(run);
      // Pulling an image or making a sandbox can take a while: the run waits in `preparing`, where a
      // cancel is held until this settles, and the request that started it is answered meanwhile.
      this.trackInFlight(
        this.making,
        id,
        this.makeIsolated(repo, id, isolation, target.agent.spec.program).then(
          (failure) => {
            this.tell(id, failure === null ? { type: 'READY' } : { type: 'FAILED', error: failure });
            // Ready after the request that started it was answered: nothing else will give it a slot.
            this.pump();
          },
          (error: unknown) => this.tell(id, { type: 'FAILED', error: (error as Error).message })
        )
      );
    }
    return this.store.get(id) ?? run;
  }

  /**
   * Makes an isolated run's container volume or sandbox from its branch. Answers what went wrong,
   * or null. Whatever was made of it is removed, so a failed run leaves nothing behind; when it
   * cannot be removed, the record keeps its place so removing the run tries again.
   */
  private async makeIsolated(repo: RepoInfo, id: string, mode: RunIsolation['mode'], agentProgram: string): Promise<string | null> {
    const run = this.store.get(id);
    if (!run) return 'The run’s record is gone.';
    try {
      run.isolation = await this.places.makePlace(this.ctx, repo, run, mode, agentProgram, (text) => this.status(id, text));
      this.store.save(run);
      this.publish(run);
      return null;
    } catch (error) {
      const place: RunIsolation =
        run.isolation ??
        (mode === 'container'
          ? { mode: 'container', volume: placeName(id), image: this.ctx.user.container.image }
          : { mode: 'sandbox', sandbox: placeName(id) });
      try {
        await this.places.removePlace(this.ctx, place);
        // It is gone: the record no longer names a place that is not there.
        run.isolation = null;
        this.store.save(run);
        this.publish(run);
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

  /** Makes a run's branch and worktree. Returns what went wrong, or null. */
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

  // ── Lifecycles.

  /** Takes up a run: from here until it has ended, its lifecycle says where it is. */
  private begin(id: string, from: LifecycleInput['from'], setup = false): Life {
    const actor = createActor(this.lifecycle, { input: { id, from, killGraceMs: this.killGraceMs, setup }, clock: quietClock });
    let settle = () => {};
    const life: Life = { actor, ended: new Promise<void>((resolve) => (settle = resolve)) };
    const leave = () => {
      if (this.lives.get(id) === life) this.lives.delete(id);
      settle();
      // Whatever slot the run held is free now.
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

  /**
   * Runs one of the things a lifecycle asks for. A failure is reported and goes no further: an
   * error thrown out of a lifecycle would stop it, and its run would never end.
   */
  private attempt(id: string, what: string, effect: () => void): void {
    try {
      effect();
    } catch (error) {
      console.error(`[sakuban] run ${id}: ${what} failed:`, error);
    }
  }

  /** Starts waiting runs while there are free slots, oldest first. */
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

  /** Starts the agent of a run that was given a slot, and tells its lifecycle how that went. */
  private startAgent(id: string): void {
    // Readying a place starts a container or sandbox, so close waits for it like a place being made.
    this.trackInFlight(
      this.launching,
      id,
      this.launch(id).then(
        () => this.tell(id, { type: 'STARTED' }),
        (error: unknown) => {
          // A process that did start is followed, whatever went wrong after it was started.
          if (this.active.has(id)) return this.tell(id, { type: 'STARTED' });
          const refused = error instanceof LaunchRefused;
          if (!refused) console.error('[sakuban] run could not start:', error);
          this.tell(id, { type: 'FAILED', error: refused ? error.message : `The agent could not be started: ${(error as Error).message}` });
        }
      )
    );
  }

  /** Keeps work in a bucket until it settles, so close waits for it before letting go of the workspace. */
  private trackInFlight(bucket: Map<string, Promise<void>>, id: string, work: Promise<unknown>): void {
    const done: Promise<void> = work.then(() => undefined, () => undefined);
    const forgotten: Promise<void> = done.finally(() => {
      if (bucket.get(id) === forgotten) bucket.delete(id);
    });
    bucket.set(id, forgotten);
  }

  /** Stops a place this server started but will not use, saying so when it cannot. */
  private async stopPlaceQuietly(id: string, isolation: RunIsolation): Promise<void> {
    try {
      await this.places.stopPlace(this.ctx, isolation);
    } catch (error) {
      console.error(`[sakuban] run ${id}: the place could not be stopped:`, error);
    }
  }

  private parserKind(agentId: string): ParserKind {
    // Read with the parser this agent's spec names. An agent no longer configured is read as plain
    // text: its own format is no longer known.
    return agentSpecs(this.ctx).find((s) => s.id === agentId)?.adapter.parser ?? 'text';
  }

  /** Starts a run's agent. Throws when it could not be started; `LaunchRefused` says why in the author's words. */
  private async launch(id: string): Promise<void> {
    const run = this.store.get(id);
    if (!run || run.status !== 'queued') throw new LaunchRefused('The run is no longer waiting to start.');

    const agent = await getAgent(this.ctx, run.agentId).catch(() => null);
    if (!agent || !agent.info.available || !agent.executable) {
      throw new LaunchRefused(`${run.agentLabel} is not available: ${agent?.info.reason ?? 'it is no longer configured'}`);
    }
    const repo = await repoInfo(this.ctx.root);
    const cwd = run.worktreePath ? join(run.worktreePath, repo?.prefix ?? '') : null;
    if (!cwd || run.worktreeRemoved || !existsSync(cwd)) throw new LaunchRefused('The run’s worktree is missing.');

    // A continuation's place is its parent's. If the parent's work is being brought out of it, wait
    // for that rather than starting an agent in a place that is being read.
    const parentCollect = run.parentRunId ? this.collecting.get(run.parentRunId) : undefined;
    if (parentCollect) await parentCollect;

    // An isolated run's agent is started for its container or sandbox, never in the worktree,
    // which only Sakuban writes in, and never without its boundary.
    let place: PlaceLaunch | null = null;
    if (run.isolation) {
      if (!repo) throw new LaunchRefused('The repository is missing.');
      try {
        place = await this.places.preparePlace(this.ctx, repo, run, run.isolation, agent.executable, repo.prefix);
      } catch (error) {
        // It may have started the container or sandbox before failing: that is not left running.
        await this.stopPlaceQuietly(id, run.isolation);
        throw new LaunchRefused(`The run’s ${run.isolation.mode} could not be started: ${(error as Error).message}`);
      }
    }

    // The server may have stopped while the place was being readied, or lost the workspace to
    // another one. An agent started now would be one no server follows, in a place its own server
    // does not own: refuse, and do not leave what was just started running.
    if (this.closed || !this.owner) {
      if (place && run.isolation) await this.stopPlaceQuietly(id, run.isolation);
      throw new LaunchRefused('Sakuban stopped before the agent could be started.');
    }

    const paths = this.store.paths(id);
    const prompt = this.store.readText(id, 'context') ?? '';
    // Where an agent that keeps sessions of its own puts them, with or without isolation: never a
    // folder the workspace could choose through its own settings.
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
        env: { ...agentEnv(id, agentCwd), ...place?.env },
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
    const stdoutOffset = existsSync(paths.stdout) ? fstatSize(paths.stdout) : 0;
    const stderrOffset = existsSync(paths.stderr) ? fstatSize(paths.stderr) : 0;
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
      stdoutRest: Buffer.alloc(0),
      stderrRest: Buffer.alloc(0),
      stderrEvents: 0,
      identityCheckedAt: Date.now(),
      lastSaved: 0,
      dirty: false,
    };
    this.active.set(id, active);
    return active;
  }

  // ── Following output.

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

  /**
   * Reads what a run's agent has written and tells its lifecycle when the process is gone or has
   * taken too long. What happens next is the lifecycle's decision, and one run being finalised
   * never keeps the others from being followed.
   */
  private service(active: Active): void {
    const life = this.lives.get(active.id);
    if (!life || !isFollowed(life.actor.getSnapshot())) return; // still being started, or already being finalised
    this.drain(active);
    // After a restart there is no child handle, only a pid, and a pid can be handed to a new process
    // once the old one is gone. Checking the start time costs a `ps`, so it is done every few seconds.
    let ended: boolean;
    if (active.child) {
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

  /** Reads whatever the agent has written since last time and turns complete lines into events. */
  private drain(active: Active, flush = false): void {
    const paths = this.store.paths(active.id);
    const events: ParsedEvent[] = [];

    const out = splitLines(active.stdoutRest, readFrom(paths.stdout, active.stdoutOffset + active.stdoutRest.length));
    active.stdoutOffset += out.consumed;
    active.stdoutRest = Buffer.from(out.rest);
    const outLines = out.lines;
    if (flush && active.stdoutRest.length > 0) {
      outLines.push(active.stdoutRest.toString('utf8'));
      active.stdoutOffset += active.stdoutRest.length;
      active.stdoutRest = Buffer.alloc(0);
    }
    for (const line of outLines) events.push(...active.parser.feed(line));

    const err = splitLines(active.stderrRest, readFrom(paths.stderr, active.stderrOffset + active.stderrRest.length));
    active.stderrOffset += err.consumed;
    active.stderrRest = Buffer.from(err.rest);
    const errLines = err.lines;
    if (flush && active.stderrRest.length > 0) {
      errLines.push(active.stderrRest.toString('utf8'));
      active.stderrOffset += active.stderrRest.length;
      active.stderrRest = Buffer.alloc(0);
    }
    for (const line of errLines) {
      if (!line.trim()) continue;
      active.stderrEvents++;
      if (active.stderrEvents <= STDERR_EVENT_LIMIT) events.push({ kind: 'stderr', text: line });
      else if (active.stderrEvents === STDERR_EVENT_LIMIT + 1) {
        events.push({ kind: 'status', text: `Further standard error output is only in ${paths.stderr}` });
      }
    }
    if (flush) events.push(...active.parser.finish());

    if (events.length === 0 && outLines.length === 0) return;
    this.emit(active.id, events);
    const proc = this.store.readProc(active.id);
    if (proc) this.store.writeProc(active.id, { ...proc, stdoutOffset: active.stdoutOffset, stderrOffset: active.stderrOffset });

    const run = this.store.get(active.id);
    if (!run) return;
    run.usage = active.parser.usage();
    run.sessionId ??= active.parser.sessionId;
    // An id is allocated before the agent starts; only its output says the session was saved. A
    // continuation reuses its parent's session, which was saved before the parent could be continued.
    if (active.parser.sessionSaved !== null && run.parentRunId === null) run.sessionSaved = active.parser.sessionSaved;
    run.resolvedModel = active.parser.resolvedModel ?? run.resolvedModel;
    active.dirty = true;
    if (Date.now() - active.lastSaved > 1000 || flush) {
      active.lastSaved = Date.now();
      active.dirty = false;
      this.store.save(run);
      this.publish(run);
    }
  }

  // ── Stopping.

  private announceStop(context: LifecycleContext): void {
    const text = context.stopReason === 'timeout' ? `Stopping: the run exceeded ${this.ctx.user.runTimeoutMinutes} minutes` : 'Cancelling';
    this.attempt(context.id, 'writing to its log', () => this.status(context.id, text));
  }

  /** Signals a run's process group: a request to stop, or the kill for what ignored the request. */
  private signal(id: string, signal: 'SIGTERM' | 'SIGKILL'): void {
    const active = this.active.get(id);
    if (!active) return;
    this.attempt(id, `sending ${signal}`, () => {
      // The kill comes after a wait, and a pid may have been handed to something else by then.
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
    // The lifecycle knows what a cancel means where the run is now: not starting it, stopping its
    // agent, or nothing at all once the agent has exited.
    life.actor.send({ type: 'CANCEL' });
    // Give it a moment to stop so the answer usually carries the final state.
    const patience = pause(this.killGraceMs + 2000);
    await Promise.race([life.ended, patience.done]);
    patience.cancel();
    return this.store.get(run.id) ?? run;
  }

  // ── Finishing.

  /** Makes a run's record final, then lets its lifecycle end. */
  private finish(context: LifecycleContext): void {
    const { id } = context;
    const active = this.active.get(id);
    const run = this.store.get(id);
    const work: Promise<boolean> = active
      ? this.finalize(active, context.stopReason)
      : run
        ? this.finishUnstarted(run, context.unstarted ?? { status: 'failed', endReason: 'interrupted', error: null }).then(() => false)
        : Promise.resolve(false);
    // Winding a run up collects or removes its place: close waits for it as it waits for a make.
    this.trackInFlight(this.collecting, id, work);
    void work
      .catch((error) => {
        this.abandon(id, `This run could not be finalised: ${(error as Error).message}`, error);
        return false;
      })
      .then((check) => this.tell(id, { type: 'FINISHED', check }));
  }

  /**
   * The last resort for a run whose ending could not be written down properly. Its lifecycle is
   * over either way, and a record left saying `running` would look alive for ever.
   */
  private abandon(id: string, message: string, error: unknown): void {
    console.error(`[sakuban] run ${id}: ${message}`, error);
    const run = this.store.get(id);
    if (!run || !isActive(run)) return;
    Object.assign(run, { status: 'failed' as RunStatus, endReason: 'interrupted' as RunEndReason, error: message, finishedAt: now() });
    try {
      this.store.save(run);
      this.publish(run);
    } catch {
      // Reported above; the record stays as it was on disk.
    }
  }

  /** For a run that never started a process (cancelled while queued, or failed to start). */
  private async finishUnstarted(run: Run, how: Unstarted): Promise<void> {
    // An isolated run that never started has no work in its place, so it goes: nothing of a run
    // nobody started is left behind or left running. A continuation shares its parent's place,
    // which holds the parent's work, so it stays. A place that cannot be removed is said so and
    // kept on the record, so removing the run tries again.
    if (run.isolation && run.parentRunId === null) {
      const isolation = run.isolation;
      try {
        await this.places.removePlace(this.ctx, isolation);
        // It is confirmed gone: the record no longer names it.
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
    // The record changes only now, in one step: while its changes were measured the run was still
    // queued, so nothing could treat it as over (and delete it) before it was written down.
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

  /** Records how a run's agent ended. Answers whether the workspace's check command is to run now. */
  private async finalize(active: Active, stopReason: StopReason | null): Promise<boolean> {
    const id = active.id;
    try {
      this.drain(active, true);
      const run = this.store.get(id);
      if (!run) return false;
      const exit = this.store.readExit(id) ?? active.exited;

      // Its own record of the session, when its adapter says it keeps one. A custom agent that
      // merely prints the same output format declares none, so it is never run a second time with
      // another agent's arguments.
      const adapter = agentSpecs(this.ctx).find((spec) => spec.id === run.agentId)?.adapter;
      if (adapter?.capabilities.readBack) await this.readSessionRecord(adapter, active, run);
      // Anything the agent left running in its group (a dev server, a watcher) goes with it. Only
      // for a group known to be ours: after a restart the pid of a long-dead wrapper may be reused.
      if (active.child || processAlive(active.pid, active.startTime)) {
        signalGroup(active.pid, 'SIGTERM');
        this.killGroupLater(active.pid);
      }

      const parser = active.parser;
      run.usage = parser.usage();
      run.sessionId ??= parser.sessionId;
      // An id is allocated before the agent starts; only its output says the session was saved.
      // A continuation reuses its parent's session, which was saved before it could be continued.
      if (parser.sessionSaved !== null && run.parentRunId === null) run.sessionSaved = parser.sessionSaved;
      run.resolvedModel = parser.resolvedModel ?? run.resolvedModel;
      run.exitCode = exit?.code ?? null;
      // The wrapper writes down when the agent ended, also when no server was watching. A process
      // that was killed with it left no such note; the last time it wrote anything is the nearest.
      run.agentExitedAt = exit?.at ?? this.lastOutputAt(id);

      let status: RunStatus;
      let endReason: RunEndReason;
      let error: string | null = null;
      let resetsAt: string | null = null;
      const terminal = parser.terminal;
      // What the agent's own output says stopped it, when that was not its work.
      const failure = parser.failure;
      if (stopReason === 'cancelled') {
        status = 'cancelled';
        endReason = 'cancelled';
      } else if (stopReason === 'timeout' && failure?.kind === 'usage-limit') {
        // It was waiting for the limit to reset when its time ran out: the limit is what stopped it.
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
          // Its work is not on its branch, so the run did not do what it was for whatever the agent
          // said: it never shows as succeeded, and the branch's old head is not its outcome. The
          // agent's own ending is kept, so a bring-out that works later restores it.
          broughtOut = false;
          run.agentEnding = { status, endReason, error, resetsAt, summary: parser.summary };
          status = 'failed';
          endReason = 'bring-out-failed';
          error = why;
        } else if (run.parentRunId !== null) {
          // This run's place is its parent's, so its work came out too: the parent's stranded
          // ending is over.
          await this.settleParentBringOut(run);
        }
      } else if (run.worktreePath && !run.worktreeRemoved && existsSync(run.worktreePath)) {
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

  /**
   * Brings an isolated run's work out of its container or sandbox and onto its branch. Answers null
   * when it came out, or why it did not: what cannot be brought out stays where it is, the run ends
   * as failed, and continuing it tries again. Only ever called for a run whose agent started, which
   * means its place was made.
   */
  private async bringOut(run: Run): Promise<string | null> {
    const isolation = run.isolation!;
    const where = isolation.mode === 'container' ? 'its container' : 'its sandbox';
    try {
      const repo = await repoInfo(this.ctx.root);
      if (!repo) throw new Error('the repository is missing');
      const { head, committed, warning } = await this.places.collectPlace(this.ctx, repo, run, isolation);
      if (committed) this.status(run.id, `Committed the changes the agent left uncommitted, in ${where}`);
      if (warning) this.status(run.id, warning);
      this.status(run.id, `Brought the work out of ${where}: ${run.branch} is at ${head.slice(0, 8)}`);
      return null;
    } catch (error) {
      const why = `The work could not be brought out of ${where}: ${(error as Error).message}. It is kept there; continuing the run, or bringing it out again, tries again.`;
      this.status(run.id, why, true);
      return why;
    }
  }

  /**
   * Brings an ended isolated run's work out again, after an earlier bring-out failed. Continuing or
   * resuming the run already collects at its end; this is for when neither is open — no saved
   * session, no agent to resume — so work stuck in a place is never forgotten. The agent's own
   * ending comes back when the work does; when it does not, the run stays as it is with the reason.
   */
  async bringOutAgain(id: unknown): Promise<Run> {
    await this.requireOwner();
    if (this.closed) throw new HttpError(409, 'Sakuban is stopping, so the work cannot be brought out now.');
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'The run is still in progress.');
    if (!run.isolation) throw new HttpError(409, 'This run did not run in a container or sandbox.');
    if (run.endReason !== 'bring-out-failed' || !run.agentEnding) {
      throw new HttpError(409, 'This run’s work is not waiting to be brought out.');
    }
    // A continuation carries the same place on and collects it when it ends. A child that started
    // holds the place; one that never started has nothing to collect it, so the parent's own retry
    // is the only way the work can still come out.
    const holder = this.store.all().find((other) => other.parentRunId === run.id && (isActive(other) || other.startedAt !== null));
    if (holder) {
      throw new HttpError(409, 'This run was continued, and the continuation holds its place; bring its work out instead.');
    }
    if (this.continuing.has(run.id)) throw new HttpError(409, 'This run is already being continued or resumed.');
    if (!(await this.places.placeExists(this.ctx, run.isolation))) {
      // It may be gone, or the program that reaches it may be missing; either way, nothing can be read.
      throw new HttpError(409, 'This run’s place is not available now, so its work cannot be brought out.');
    }
    // Checked after the last wait, so two requests arriving together cannot both begin a collect:
    // what follows runs without an await until the run is claimed in `collecting`.
    if (this.collecting.has(run.id)) throw new HttpError(409, 'This run’s work is already being brought out.');
    const work = this.collectAgain(run);
    this.trackInFlight(this.collecting, run.id, work);
    return work;
  }

  /** Collects an ended run's work and puts back the ending its agent's own work had, or records the new failure. */
  private async collectAgain(run: Run): Promise<Run> {
    const isolation = run.isolation!;
    const where = isolation.mode === 'container' ? 'its container' : 'its sandbox';
    try {
      const repo = await repoInfo(this.ctx.root);
      if (!repo) throw new Error('the repository is missing');
      const { head, committed, warning } = await this.places.collectPlace(this.ctx, repo, run, isolation);
      if (committed) this.status(run.id, `Committed the changes the agent left uncommitted, in ${where}`);
      if (warning) this.status(run.id, warning);
      this.status(run.id, `Brought the work out of ${where} again: ${run.branch} is at ${head.slice(0, 8)}`);
      const ending = run.agentEnding!;
      try {
        run.outcome = await this.measure(run, ending.summary ?? null);
      } catch (error) {
        run.outcome = null;
        this.status(run.id, `The changes could not be measured: ${(error as Error).message}`, true);
      }
      // The ending is cleared on the record that is written, not before it: a failure to write the
      // record must not lose the way back to it.
      const restored: Run = {
        ...run,
        status: ending.status,
        endReason: ending.endReason,
        error: ending.error,
        resetsAt: ending.resetsAt ?? null,
        agentEnding: null,
      };
      this.store.save(restored);
      this.status(run.id, `The run’s own ending is back: ${ending.status}${ending.endReason ? ` (${ending.endReason})` : ''}`);
      this.publish(restored);
      return this.store.get(run.id)!;
    } catch (error) {
      const why = `The work could not be brought out of ${where}: ${(error as Error).message}. It is kept there; bringing it out again may work.`;
      run.status = 'failed';
      run.endReason = 'bring-out-failed';
      run.error = why;
      this.store.save(run);
      this.status(run.id, why, true);
      this.publish(run);
      return this.store.get(run.id)!;
    }
  }

  /**
   * A continuation shares its parent's place, so collecting at its end brings the parent's work out
   * too. The parent's stranded ending is then over: it takes back the ending its own agent's work
   * had, and the work it left is measured on its branch.
   */
  private async settleParentBringOut(child: Run): Promise<void> {
    const parent = child.parentRunId ? this.store.get(child.parentRunId) : undefined;
    if (!parent || parent.endReason !== 'bring-out-failed' || !parent.agentEnding) return;
    const ending = parent.agentEnding;
    try {
      parent.outcome = await this.measure(parent, ending.summary ?? null);
    } catch (error) {
      parent.outcome = null;
      this.status(parent.id, `The changes could not be measured: ${(error as Error).message}`, true);
    }
    parent.status = ending.status;
    parent.endReason = ending.endReason;
    parent.error = ending.error;
    parent.resetsAt = ending.resetsAt ?? null;
    parent.agentEnding = null;
    this.store.save(parent);
    this.status(parent.id, `Run ${child.id} brought out the work kept in its place, so its own ending is back`);
    this.publish(parent);
  }

  /** The last time a run's agent wrote any output, or null. */
  private lastOutputAt(id: string): string | null {
    const paths = this.store.paths(id);
    const times = [modifiedAt(paths.stdout), modifiedAt(paths.stderr)].filter((t): t is number => t !== null);
    return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
  }

  /**
   * Whether the check command can run in a run's worktree: there is one, and nothing is left
   * uncommitted there, since what the check changes is undone afterwards and must not take the
   * agent's work with it.
   */
  private async checkable(run: Run): Promise<boolean> {
    // It would run the agent's code on the author's machine, outside the run's boundary.
    if (run.isolation) return false;
    if (!this.ctx.scripts.check || !this.workdir(run)) return false;
    const status = await git(run.worktreePath!, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (status.code === 0 && status.stdout === '') return true;
    this.status(run.id, 'The check was not run: the worktree has changes that could not be committed', true);
    return false;
  }

  // ── The workspace's setup and check commands.

  /**
   * Runs the setup or check command in a run's worktree for its lifecycle, keeps the result on the
   * record and answers with SCRIPT_DONE. A STOP from the lifecycle stops it. When the lifecycle
   * itself stops, because the server is closing, the command is stopped and nothing more is
   * written: the next server records it as interrupted.
   */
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
      // Answered after the phase has begun, as an answer from a command would be.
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
    // Tidying up after the command runs to its end even while the server closes: `close()` waits
    // for it before letting the workspace go, so nothing else can be using the worktree meanwhile.
    const work = handle.done
      .then(async (result) => {
        // Nothing of the command is left now, so neither is its process record.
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
    return () => handle.stop('shutdown'); // nothing, once it has ended
  }

  private recordScript(id: string, kind: 'setup' | 'check', result: ScriptResult): void {
    const run = this.store.get(id);
    if (!run) return;
    run[kind] = result;
    this.store.save(run);
    this.publish(run);
  }

  /**
   * Puts a run's worktree back as the run left it. What its check changed, outside ignored files,
   * would otherwise be committed by a later continuation as if the agent had written it. The force
   * is given twice so a repository the check made inside the worktree goes too. Answers the check's
   * result, with an error added when something could not be undone.
   */
  private async undoCheck(run: Run, result: ScriptResult): Promise<ScriptResult> {
    const wt = run.worktreePath;
    if (!wt || run.worktreeRemoved || !existsSync(wt)) return result;
    let left: string;
    try {
      const repo = await repoInfo(wt);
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

  /** Kills what is still in a run's process group after the grace period: something that ignored the request to stop. */
  private killGroupLater(pid: number): void {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL'); // the group only, never the bare pid, which may belong to something else by now
      } catch {
        // Nothing is left in the group.
      }
    }, this.killGraceMs);
    timer.unref();
  }

  /**
   * Reads the agent's own record of the session it ran, when its adapter says it keeps one, so the
   * counts are the agent's final ones rather than what its output happened to carry. What is read
   * and how is the adapter's business; what could not be read is said in the run's log.
   */
  private async readSessionRecord(adapter: AgentAdapter, active: Active, run: Run): Promise<void> {
    if (!adapter.readBack) return;
    const agent = await getAgent(this.ctx, run.agentId).catch(() => null);
    if (!agent?.executable || !run.worktreePath) return;
    const cwd = existsSync(run.worktreePath) ? run.worktreePath : this.ctx.root;
    const outcome = await adapter.readBack({
      executable: agent.executable,
      cwd,
      env: agentEnv(run.id, cwd),
      sessionId: active.parser.sessionId ?? run.sessionId,
      sinceMs: run.parentRunId && run.startedAt ? Date.parse(run.startedAt) - 250 : null,
      parser: active.parser,
    });
    if (outcome === 'unreadable') {
      this.status(run.id, 'opencode’s session record could not be read; token counts are from its output only');
    } else if (outcome === 'unparsable') {
      this.status(run.id, 'opencode’s session record could not be parsed; token counts are from its output only');
    }
  }

  /** Commits whatever the agent left uncommitted, as Sakuban: unsigned, hooks skipped, with trailers. */
  private async commitLeftovers(run: Run): Promise<boolean> {
    const wt = run.worktreePath!;
    // A commit the agent was killed in the middle of leaves a stale lock behind.
    const lockPath = (await git(wt, ['rev-parse', '--git-path', 'index.lock'])).stdout.trim();
    if (lockPath) {
      const absolute = resolve(wt, lockPath);
      if (existsSync(absolute)) rmSync(absolute, { force: true });
    }
    const status = await gitOk(wt, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (!status) return false;
    const repo = await repoInfo(wt);
    const key = repo?.commonDir ?? wt;
    const model = run.resolvedModel ?? run.model ?? 'default';
    const message = [
      `Sakuban: work ${run.agentLabel} left uncommitted`,
      '',
      `Sakuban-Run: ${run.id}`,
      `Sakuban-Section: ${run.sectionRef}`,
      `Sakuban-Revision: ${run.revision}`,
      `Sakuban-Model: ${model}`,
      '',
    ].join('\n');
    await withRepoLock(key, async () => {
      await gitRetry(wt, ['add', '-A']);
      const identity = await commitIdentityEnv(wt);
      await gitRetry(wt, [...SAKUBAN_COMMIT_CONFIG, 'commit', '--no-verify', '--quiet', '-F', '-'], { input: message, env: identity });
    });
    return true;
  }

  /** What a run changed: commits and files from its base commit to its head, split into code and spec. */
  private async measure(run: Run, summary: string | null): Promise<RunOutcome | null> {
    if (!run.baseCommit) return null;
    const repo = await repoInfo(this.ctx.root);
    if (!repo) return null;
    const spec = specRepoPath(this.ctx, repo);
    const wt = run.worktreePath && !run.worktreeRemoved && existsSync(run.worktreePath) ? run.worktreePath : null;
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

  // ── Recovery after a restart.

  private async recover(): Promise<void> {
    this.store.load();
    this.prefix = (await repoInfo(this.ctx.root).catch(() => null))?.prefix ?? this.prefix;
    for (const run of this.store.all()) {
      if (this.lives.has(run.id)) continue;
      try {
        await this.settleScripts(run);
        // A queued record with a process record was written just before the server stopped, between
        // the process record and the record saying the agent is running. The agent did start: it is
        // picked up as running, never recorded as never started under a live agent.
        if (run.status === 'running' || (run.status === 'queued' && this.store.readProc(run.id) !== null)) {
          await this.recoverRunning(run);
        } else if (run.status === 'queued') {
          // Waiting when the last server stopped. It is not started now: only a run the author asks
          // for while this server is up is ever started, never one found on disk. finishUnstarted
          // removes a place it had made, or was making, before it is recorded.
          await this.finishUnstarted(run, { status: 'failed', endReason: 'interrupted', error: 'Sakuban stopped before this run started. Start it again.' });
        }
      } catch (error) {
        // One unreadable run must not keep the server from starting.
        this.lives.get(run.id)?.actor.stop();
        this.active.delete(run.id);
        this.abandon(run.id, `This run could not be picked up after Sakuban restarted: ${(error as Error).message}`, error);
      }
    }
    this.pump();
  }

  /**
   * A setup or check command the last server was running when it stopped went with it. Its result
   * is recorded as interrupted, and what a check had changed in the worktree is undone.
   */
  private async settleScripts(run: Run): Promise<void> {
    // A server that died could not stop its command: stop what is left of it before tidying up after it.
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
      this.store.save(run);
      this.publish(run);
    }
  }

  /**
   * Stops a command's process group that outlived its server: asked first, killed after the grace
   * period. Its leader may be gone while what it started lives on. A process id is not handed out
   * again while a group of that id exists, so a group whose leader is gone is still the command's;
   * a leader that is there but started at another time is something else, and is left alone.
   */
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
    // The agent started; a record caught between its process record and its running state is put
    // right, with the time the process record says it started.
    if (run.status === 'queued' && proc) {
      run.status = 'running';
      run.startedAt ??= proc.spawnedAt;
      this.store.save(run);
      this.publish(run);
    }
    const parser = createParser(this.parserKind(run.agentId));
    const paths = this.store.paths(run.id);
    // Rebuild the parser's state from the output already turned into events.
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
      // It ended while no server was watching: finalise it before anything else is answered.
      await this.begin(run.id, 'exited').ended;
    }
  }

  // ── Continuing.

  async cont(id: unknown): Promise<Run> {
    const repo = await this.requireRepo();
    const parent = this.store.require(id);
    // The checks below wait on git, so two requests for one run (a double click) could both pass them.
    if (this.continuing.has(parent.id)) throw new HttpError(409, 'This run is already being continued.');
    this.continuing.add(parent.id);
    try {
      return await this.continueFrom(repo, parent);
    } finally {
      this.continuing.delete(parent.id);
    }
  }

  private async continueFrom(repo: RepoInfo, parent: Run): Promise<Run> {
    if (isActive(parent)) throw new HttpError(409, 'This run is still in progress. Let it finish, or cancel it, before continuing it.');
    if (this.inUse(parent)) throw new HttpError(409, 'This run’s check is still running in its worktree. Let it finish, or stop it, first.');
    const child = this.store.all().find((r) => r.parentRunId === parent.id);
    if (child) throw new HttpError(409, `This run was already continued by run ${child.id}. Continue that one instead.`);
    if (parent.worktreeRemoved || !parent.worktreePath || !existsSync(parent.worktreePath)) {
      throw new HttpError(409, 'This run’s worktree has been removed, so there is nothing to continue.');
    }
    if (!parent.startedAt || parent.endReason === 'setup-failed' || parent.endReason === 'spawn-failed') {
      throw new HttpError(409, 'This run’s agent never started, so there is no session to continue. Start a new run instead.');
    }
    if (!parent.sessionId) throw new HttpError(409, 'The agent did not report a session for this run, so it cannot be continued.');
    // The id was allocated before the agent started; a run that ended before its first message
    // never wrote a session, so there is nothing to open.
    if (parent.sessionSaved === false) throw new HttpError(409, 'The agent never saved a session for this run, so it cannot be continued.');
    // The session id came from the agent's output and goes back onto its command line.
    if (!SESSION_ID_RE.test(parent.sessionId)) throw new HttpError(409, 'The session this run reported cannot be resumed.');
    const agent = await getAgent(this.ctx, parent.agentId).catch(() => null);
    if (!agent) throw new HttpError(409, `${parent.agentLabel} is no longer configured.`);
    if (!agent.spec.adapter.capabilities.resumeSession) {
      throw new HttpError(409, `${agent.info.label} cannot resume a session, so its runs cannot be continued.`);
    }
    if (!agent.info.available) throw new HttpError(409, `${agent.info.label} is not available: ${agent.info.reason ?? ''}`.trim());
    if (this.store.all().some((r) => r.sessionId === parent.sessionId && isActive(r))) {
      throw new HttpError(409, 'Another run is using this agent session.');
    }
    await this.requireSamePlace(parent, agent.spec.isolation, agent.info.label, 'continue');

    const snapshot = await this.snapshot(repo, false);
    const ws = buildWorkspace(snapshot.files);
    const section = resolveStoredRef(ws, parent.sectionRef);
    if (!section) throw new HttpError(409, 'The section this run implemented is no longer in the specification.');
    const compiled = compileContext(ws, section.ref, parent.scope, { specDir: this.ctx.specDir })!;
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

    const runId = newRunId();
    const run: Run = {
      ...this.childOf(parent, runId, 'changes'),
      model: validateModel(parent.model),
      effort: validateEffort(agent.spec, parent.effort),
      sectionRef: compiled.targetRef,
      sectionTitle: section.title,
      coveredRefs: compiled.coveredRefs,
      agentLabel: agent.info.label,
      agentVersion: agent.info.version,
      resolvedModel: null,
      command: [],
      revision: compiled.revision,
      contextChars: note.length,
      contextTokensEstimate: Math.ceil(note.length / 4),
      contextParts: compiled.parts,
    };
    this.store.writeText(runId, 'context', note);
    this.store.writeText(runId, 'compiled', compiled.text);
    this.store.save(run);
    const what = [drift.target ? 'the target' : null, drift.context.length > 0 ? `context (${drift.context.join(', ')})` : null]
      .filter(Boolean)
      .join(' and ');
    this.status(runId, `Continuing run ${parent.id} because ${what} changed`);
    this.publish(run);
    // Its worktree is the parent's, so it only has to wait for a slot.
    this.begin(runId, 'waiting');
    this.pump();
    return this.store.get(runId)!;
  }

  /**
   * Refuses to carry on a run whose work is not where its agent would look for it, or whose agent
   * is now set to run elsewhere: continuing must never run an agent without the boundary its
   * author now asks for, nor move a run's work between places.
   */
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

  /**
   * A new run carrying on `parent` in its worktree, branch and session: everything about how the
   * parent went is left behind, and the new run waits for a slot.
   */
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
      // The parent's ending, stranded or not, belongs to the parent.
      agentEnding: null,
      createdAt: now(),
      startedAt: null,
      agentExitedAt: null,
      finishedAt: null,
      resetsAt: null,
      // Its worktree was set up for the parent; the check runs again after this run's own agent.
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

  /** Picks up a run that stopped before it finished, in the same worktree and session, with the same specification. */
  async resume(id: unknown): Promise<Run> {
    const repo = await this.requireRepo();
    const parent = this.store.require(id);
    // The checks below wait on git, so two requests for one run (a double click) could both pass them.
    if (this.continuing.has(parent.id)) throw new HttpError(409, 'This run is already being continued.');
    this.continuing.add(parent.id);
    try {
      return await this.resumeFrom(repo, parent);
    } finally {
      this.continuing.delete(parent.id);
    }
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
    if (parent.worktreeRemoved || !parent.worktreePath || !existsSync(parent.worktreePath)) {
      throw new HttpError(409, 'This run’s worktree has been removed, so there is nothing to resume.');
    }
    if (!parent.sessionId) throw new HttpError(409, 'The agent did not report a session for this run, so it cannot be resumed.');
    // The id was allocated before the agent started; a run that ended before its first message
    // never wrote a session, so there is nothing to open.
    if (parent.sessionSaved === false) throw new HttpError(409, 'The agent never saved a session for this run, so it cannot be resumed.');
    if (!SESSION_ID_RE.test(parent.sessionId)) throw new HttpError(409, 'The session this run reported cannot be resumed.');
    const agent = await getAgent(this.ctx, parent.agentId).catch(() => null);
    if (!agent) throw new HttpError(409, `${parent.agentLabel} is no longer configured.`);
    if (!agent.spec.adapter.capabilities.resumeSession) throw new HttpError(409, `${agent.info.label} cannot resume a session, so its runs cannot be resumed.`);
    if (!agent.info.available) throw new HttpError(409, `${agent.info.label} is not available: ${agent.info.reason ?? ''}`.trim());
    if (this.store.all().some((r) => r.sessionId === parent.sessionId && isActive(r))) {
      throw new HttpError(409, 'Another run is using this agent session.');
    }
    await this.requireSamePlace(parent, agent.spec.isolation, agent.info.label, 'resume');

    // Resuming gives the agent nothing new, so it is only for a specification that has not changed.
    const snapshot = await this.snapshot(repo, false);
    const ws = buildWorkspace(snapshot.files);
    const section = resolveStoredRef(ws, parent.sectionRef);
    if (!section) throw new HttpError(409, 'The section this run implemented is no longer in the specification.');
    const compiled = compileContext(ws, section.ref, parent.scope, { specDir: this.ctx.specDir })!;
    if (compiled.revision !== parent.revision && contextDrift(parent.contextParts, compiled.parts)) {
      throw new HttpError(409, 'The specification has changed since this run started. Continue it instead, so the agent is given the change.');
    }
    const note = buildResumeNote({ parentRunId: parent.id, targetRef: compiled.targetRef, scope: parent.scope, revision: parent.revision, unfinished });

    const runId = newRunId();
    const run: Run = {
      ...this.childOf(parent, runId, 'resume'),
      model: validateModel(parent.model),
      effort: validateEffort(agent.spec, parent.effort),
      agentLabel: agent.info.label,
      agentVersion: agent.info.version,
      contextChars: note.length,
      contextTokensEstimate: Math.ceil(note.length / 4),
    };
    this.store.writeText(runId, 'context', note);
    this.store.writeText(runId, 'compiled', this.store.compiledContext(parent.id) ?? compiled.text);
    this.store.save(run);
    this.status(runId, `Resuming run ${parent.id}, which did not finish: ${unfinished}`);
    this.publish(run);
    // Its worktree is the parent's, so it only has to wait for a slot.
    this.begin(runId, 'waiting');
    this.pump();
    return this.store.get(runId)!;
  }

  // ── Adopting.

  /** The commit a finished run's work ends at. */
  private async headOf(repo: RepoInfo, run: Run): Promise<string | null> {
    if (run.outcome?.headCommit) return run.outcome.headCommit;
    if (!run.branch) return null;
    return (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).stdout.trim() || null;
  }

  /**
   * Applies what a run changed outside the specification to the author's checkout and stages it
   * for review. All of it or none: if any file does not apply as it stands, nothing is touched.
   * This is the only place Sakuban writes to the author's files outside the specification, and it
   * happens only when the author asks.
   */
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

  /** The specification files a run changed, as they were where it started and where it ended. */
  async proposals(id: unknown): Promise<{ files: ProposalFile[] }> {
    const run = this.get(id);
    const repo = await repoInfo(this.ctx.root);
    const changed = run.outcome?.specFiles ?? [];
    if (!repo || !run.baseCommit || changed.length === 0) return { files: [] };
    const head = await this.headOf(repo, run);
    if (!head) return { files: [] };
    const spec = specRepoPath(this.ctx, repo);
    // A chapter path as the interface names it, or null for a file that is not a chapter.
    const chapterPath = (path: string) => (path.startsWith(`${spec}/`) && /\.md$/i.test(path) && !/[\n\0]/.test(path) ? path.slice(spec.length + 1) : null);

    const wanted: Array<{ path: string; base: string | null; proposed: string | null }> = [];
    const want = (path: string | null, base: string | null, proposed: string | null) => {
      if (path !== null) wanted.push({ path, base, proposed });
    };
    for (const file of changed) {
      if (file.binary) continue;
      const at = (commit: string, path: string) => `${commit}:${path}`;
      if (file.status === 'renamed' && file.oldPath) {
        // A rename is the old chapter going and a new one arriving.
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

  /** Records what the author decided about one proposal, or forgets it when `decision` is null. */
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
    this.store.save(run);
    this.publish(run);
    return run;
  }

  // ── Verdicts, cleanup.

  async setVerdict(id: unknown, body: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    const verdict = (body as { verdict?: unknown } | null)?.verdict ?? null;
    if (verdict !== null && verdict !== 'adopted' && verdict !== 'rejected') {
      throw new HttpError(400, 'verdict must be "adopted", "rejected" or null');
    }
    run.verdict = verdict;
    this.store.save(run);
    this.publish(run);
    return run;
  }

  async removeWorktree(id: unknown): Promise<Run> {
    await this.requireOwner();
    const run = this.store.require(id);
    if (isActive(run)) throw new HttpError(409, 'The run is still in progress. Cancel it first.');
    if (this.inUse(run)) throw new HttpError(409, 'The run’s check is still running in the worktree. Stop it first.');
    if (this.collecting.has(run.id)) throw new HttpError(409, 'The run’s work is being brought out. Wait for that to finish.');
    if (run.worktreeRemoved || !run.worktreePath) {
      // The worktree is gone already; a place made for the run may not be. A failure keeps the
      // record as it is, so the author can try again.
      if (run.isolation) {
        await this.places.removePlace(this.ctx, run.isolation);
        // It is confirmed gone: the record no longer names it.
        run.isolation = null;
        this.store.save(run);
        this.publish(run);
      }
      return run;
    }
    const sharing = this.store.all().filter((r) => r.worktreePath === run.worktreePath);
    if (sharing.some((r) => this.inUse(r))) throw new HttpError(409, 'A continuation of this run is still using the worktree.');
    // The place goes first: if it cannot be removed, the worktree is still there and the record
    // still says so, rather than a record that has forgotten a place which is still running.
    if (run.isolation) {
      await this.places.removePlace(this.ctx, run.isolation);
      // It is confirmed gone: no record of these runs names it any more.
      for (const r of sharing) r.isolation = null;
    }
    await this.dropWorktree(run.worktreePath);
    for (const r of sharing) {
      r.worktreeRemoved = true;
      this.store.save(r);
      this.publish(r);
    }
    return this.store.get(run.id)!;
  }

  private async dropWorktree(path: string): Promise<void> {
    const repo = await repoInfo(this.ctx.root);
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
      const repo = await repoInfo(this.ctx.root);
      if (repo && run.branch) {
        const elsewhere = (await this.worktrees()).find(
          (w) => w.branch === run.branch && (!run.worktreePath || !samePath(w.path, run.worktreePath))
        );
        if (elsewhere) {
          throw new HttpError(409, `The branch ${run.branch} is checked out in ${elsewhere.path}. Switch that checkout to another branch first.`);
        }
      }
      // The place goes first: if it cannot be removed, nothing else has been touched and the record
      // is kept, so the author can try again.
      if (run.isolation) await this.places.removePlace(this.ctx, run.isolation);
      if (run.worktreePath && !run.worktreeRemoved) await this.dropWorktree(run.worktreePath);
      if (repo && run.branch && (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).code === 0) {
        await withRepoLock(repo.commonDir, () => gitRetry(repo.toplevel, ['branch', '-D', run.branch!]));
      }
    }
    this.store.remove(run.id);
    this.ctx.bus.publish({ type: 'run-removed', id: run.id });
    return { ok: true };
  }

  // ── Chapter renames.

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
      this.store.save(run);
      this.publish(run);
    }
  }

  // ── Diffs and worktrees.

  async diff(id: unknown, query: { path?: unknown; scope?: unknown }): Promise<RunDiff> {
    const run = this.get(id);
    const scope = query.scope ?? 'all';
    if (scope !== 'all' && scope !== 'code' && scope !== 'spec') throw new HttpError(400, 'scope must be code, spec or all');
    const path = validateRepoPath(query.path);
    const repo = await repoInfo(this.ctx.root);
    if (!repo || !run.baseCommit) return { diff: '', files: [] };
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

    const wt = run.worktreePath && !run.worktreeRemoved && existsSync(run.worktreePath) ? run.worktreePath : null;
    let cwd = repo.toplevel;
    let range: string[];
    if (isActive(run) && wt) {
      // While it runs: the worktree as it is now, committed or not (new untracked files are not shown).
      cwd = wt;
      range = [run.baseCommit];
    } else {
      const head =
        run.outcome?.headCommit ??
        (run.branch ? (await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${run.branch}`])).stdout.trim() : '');
      if (!head) return { diff: '', files: [] };
      range = [run.baseCommit, head];
    }
    const [diff, files] = await Promise.all([
      gitOk(cwd, ['diff', ...DIFF_FLAGS, '--src-prefix=a/', '--dst-prefix=b/', ...range, '--', ...pathspecs]),
      diffFiles(cwd, range[0], range[1] ?? null, pathspecs),
    ]);
    return { diff: diff ? `${diff}\n` : '', files };
  }

  async worktrees(): Promise<WorktreeInfo[]> {
    const repo = await repoInfo(this.ctx.root);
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

export { assertRunId };

export async function createRunEngine(ctx: ServerContext, options: EngineOptions = {}): Promise<RunEngine> {
  const engine = new RunEngine(ctx, options);
  await engine.init();
  return engine;
}
