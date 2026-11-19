import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { hashText } from '../src/core/hash.ts';
import type { IsolationMode, RunMode, ServerEvent } from '../src/core/types.ts';

/**
 * How one agent is invoked. This is executable configuration, so it is only ever read from the
 * author's own settings folder and never from the workspace: opening someone else's repository
 * must not be able to change what a click on "Run" executes.
 */
export interface AgentConfig {
  label?: string;
  /** Claude Code: value for --permission-mode. */
  permissionMode?: string;
  /** Claude Code: entries for --allowedTools and --disallowedTools. */
  allowedTools?: string[];
  disallowedTools?: string[];
  /** opencode: pass --auto. */
  autoApprove?: boolean;
  extraArgs?: string[];
  /** Custom agents: argv with `{model}` and `{promptFile}` placeholders. */
  command?: string[];
  prompt?: 'stdin' | 'arg' | 'file';
  parser?: 'text' | 'claude-stream-json' | 'opencode-json' | 'pi-json';
  models?: string[];
  /** Where its runs do their work, see spec/03-execution.md#isolation. Left out: the adapter's default. */
  isolation?: IsolationMode;
}

/** How container runs are made. Every key is optional; see `loadUserConfig` for the defaults. */
export interface ContainerConfig {
  /** The image a container run's tools work in. It needs git and a POSIX shell. */
  image: string;
  /** Absolute path of the docker program; null to look it up on PATH. */
  docker: string | null;
}

/** How sandbox runs are made. */
export interface SandboxConfig {
  /** Memory for each sandbox, as `sbx` takes it (`4g`); null for the sandbox tool's default. */
  memory: string | null;
  /** CPUs for each sandbox; null for the sandbox tool's default. */
  cpus: number | null;
  /** Absolute path of the sbx program; null to look it up on PATH. */
  sbx: string | null;
}

export const DEFAULT_CONTAINER_IMAGE = 'node:24-bookworm';

/** `sakuban.config.json` in the workspace. Nothing in it can run a command. */
export interface WorkspaceConfig {
  specDir: string;
  maxParallelRuns: number;
}

/**
 * A command Sakuban runs in a run's worktree: program and arguments, never through a shell. Like
 * agents it is executable configuration, so it only ever comes from the author's own settings.
 */
export interface ScriptConfig {
  command: string[];
  /** Minutes it may take before it is stopped. */
  timeoutMinutes: number;
}

/** The commands for one workspace. */
export interface WorkspaceScripts {
  /** Run in a new run's worktree before its agent starts, such as installing dependencies. */
  setup: ScriptConfig | null;
  /** Run in the worktree after an agent that succeeded, such as the project's tests. */
  check: ScriptConfig | null;
}

/** `config.json` in the author's Sakuban folder (`~/.sakuban` unless SAKUBAN_HOME is set). */
export interface UserConfig {
  agents: Record<string, AgentConfig>;
  /** Folder that holds run worktrees for every workspace. */
  worktreeRoot: string | null;
  /** Minutes a run may take before it is stopped. */
  runTimeoutMinutes: number;
  /**
   * Commands per workspace, keyed by the workspace folder as it is written in the settings: an
   * absolute path, with `~/` expanded to the author's home. Only entries that were valid are kept.
   */
  workspaces: Record<string, WorkspaceScripts>;
  /** How container runs are made, see spec/03-execution.md#isolation. */
  container: ContainerConfig;
  /** How sandbox runs are made. */
  sandbox: SandboxConfig;
}

export type Listener = (event: ServerEvent) => void;

export interface EventBus {
  publish(event: ServerEvent): void;
  subscribe(listener: Listener): () => void;
}

export interface ServerContext {
  /** Absolute workspace root. */
  root: string;
  name: string;
  /** Spec folder relative to root, posix separators. */
  specDir: string;
  /** Absolute spec folder. */
  specPath: string;
  /** Absolute `.sakuban` folder inside the workspace: run records and logs. Never committed. */
  dataDir: string;
  /** Absolute folder for this workspace's run worktrees. Outside the workspace on purpose. */
  worktreeDir: string;
  /**
   * Absolute folder, in the author's Sakuban folder, for what a workspace must not be able to
   * supply: which runs this machine created, and the processes behind them.
   */
  stateDir: string;
  /** The author's Sakuban folder. */
  home: string;
  config: WorkspaceConfig;
  user: UserConfig;
  /** This workspace's setup and check commands, from the author's settings. */
  scripts: WorkspaceScripts;
  /**
   * Whether this server starts agents or only reads runs, see spec/05-server.md#run-mode. A server
   * that only reads never takes up the workspace's runs, so every change to a run is refused.
   */
  runMode: RunMode;
  bus: EventBus;
  /** Whether runs can be started. Replaced by the run engine once it is loaded. */
  runsAvailability: () => Promise<{ available: boolean; reason: string | null }>;
  /** Called after a chapter is renamed through the API, so stored refs can follow it. Set by the run engine. */
  onChapterRenamed: (fromPath: string, toPath: string) => Promise<void>;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown
  ) {
    super(message);
  }
}

function createBus(): EventBus {
  const listeners = new Set<Listener>();
  return {
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // A broken subscriber must not stop delivery to the others.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function readJson(file: string, name: string): Record<string, unknown> | null {
  if (!existsSync(file)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${(error as Error).message}`);
  }
}

export function loadWorkspaceConfig(root: string): WorkspaceConfig {
  const defaults: WorkspaceConfig = { specDir: 'spec', maxParallelRuns: 3 };
  const input = readJson(join(root, 'sakuban.config.json'), 'sakuban.config.json');
  if (!input) return defaults;
  const specDir =
    typeof input.specDir === 'string' && input.specDir.trim()
      ? input.specDir.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
      : defaults.specDir;
  if (specDir.startsWith('/') || /^[A-Za-z]:/.test(specDir) || specDir.split('/').some((s) => s === '..' || s === '')) {
    throw new Error('sakuban.config.json: specDir must be a folder inside the workspace');
  }
  const maxParallelRuns =
    typeof input.maxParallelRuns === 'number' && input.maxParallelRuns >= 1
      ? Math.floor(input.maxParallelRuns)
      : defaults.maxParallelRuns;
  return { specDir, maxParallelRuns };
}

/** An absolute path, or null: a program named any other way would be looked up in the wrong place. */
function absolutePath(value: unknown): string | null {
  return typeof value === 'string' && isAbsolute(value) ? value : null;
}

function readContainer(input: Record<string, unknown>): ContainerConfig {
  const raw = input.container && typeof input.container === 'object' ? (input.container as Record<string, unknown>) : {};
  // An image reference may never be mistaken for a flag, nor carry a line break into a command line.
  const image =
    typeof raw.image === 'string' && raw.image.trim() === raw.image && raw.image !== '' && !raw.image.startsWith('-') && !/[\s\0]/.test(raw.image)
      ? raw.image
      : DEFAULT_CONTAINER_IMAGE;
  return { image, docker: absolutePath(raw.docker) };
}

function readSandbox(input: Record<string, unknown>): SandboxConfig {
  const raw = input.sandbox && typeof input.sandbox === 'object' ? (input.sandbox as Record<string, unknown>) : {};
  const memory = typeof raw.memory === 'string' && /^\d+[mg]$/i.test(raw.memory) ? raw.memory.toLowerCase() : null;
  const cpus = typeof raw.cpus === 'number' && Number.isInteger(raw.cpus) && raw.cpus >= 1 && raw.cpus <= 64 ? raw.cpus : null;
  return { memory, cpus, sbx: absolutePath(raw.sbx) };
}

export function loadUserConfig(home: string): UserConfig {
  const defaults: UserConfig = {
    agents: {},
    worktreeRoot: null,
    runTimeoutMinutes: 90,
    workspaces: {},
    container: readContainer({}),
    sandbox: readSandbox({}),
  };
  const input = readJson(join(home, 'config.json'), `${join(home, 'config.json')}`);
  if (!input) return defaults;
  const agents =
    input.agents && typeof input.agents === 'object' && !Array.isArray(input.agents)
      ? (input.agents as Record<string, AgentConfig>)
      : {};
  const worktreeRoot =
    typeof input.worktreeRoot === 'string' && isAbsolute(input.worktreeRoot) ? input.worktreeRoot : null;
  const runTimeoutMinutes =
    typeof input.runTimeoutMinutes === 'number' && input.runTimeoutMinutes > 0
      ? input.runTimeoutMinutes
      : defaults.runTimeoutMinutes;
  return {
    agents,
    worktreeRoot,
    runTimeoutMinutes,
    workspaces: readWorkspaces(input),
    container: readContainer(input),
    sandbox: readSandbox(input),
  };
}

/** The time limits, in minutes, a command written as a list alone gets. Checks may run longer than setups. */
const SCRIPT_DEFAULTS = { setup: 15, check: 30 } as const;
/** The longest time limit a timer can keep: 2^31 - 1 milliseconds, in whole minutes. */
const MAX_SCRIPT_MINUTES = 35_791;

type ScriptKind = keyof typeof SCRIPT_DEFAULTS;

/** What is wrong with a command, or null when it can be run. */
function commandProblem(command: unknown): string | null {
  if (!Array.isArray(command) || command.length === 0) return 'must be a non-empty list of strings';
  if (!command.every((part) => typeof part === 'string' && part !== '')) return 'must be a list of non-empty strings';
  if (command.some((part) => part.includes('\0') || /[\r\n]/.test(part))) return 'must not contain a NUL or a line break';
  if ((command[0] as string).startsWith('-')) return 'must start with the program, not with an option';
  return null;
}

/**
 * One command from the settings, either written as the list alone or as `{ command, timeoutMinutes }`.
 * A command that cannot be run is left out and said so once, with the workspace it belongs to.
 */
function readScript(value: unknown, kind: ScriptKind, where: string): ScriptConfig | null {
  const entry = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const command = entry ? entry.command : value;
  const timeoutMinutes = entry && entry.timeoutMinutes !== undefined ? entry.timeoutMinutes : SCRIPT_DEFAULTS[kind];
  const problem = commandProblem(command);
  if (problem) {
    console.warn(`[sakuban] config.json: ${where}: ${kind} ${problem}, so it was left out.`);
    return null;
  }
  // A timer cannot wait longer than about 24 days; asked to, it fires at once and would stop the command as it starts.
  if (typeof timeoutMinutes !== 'number' || !Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes > MAX_SCRIPT_MINUTES) {
    console.warn(`[sakuban] config.json: ${where}: ${kind} timeoutMinutes must be a number of minutes greater than 0 and at most ${MAX_SCRIPT_MINUTES}, so it was left out.`);
    return null;
  }
  return { command: [...(command as string[])], timeoutMinutes };
}

/** The folder a workspace key names: an absolute path, or one starting with `~/`. Null for anything else. */
function workspaceFolder(key: string): string | null {
  if (key.startsWith('~/')) return resolve(join(homedir(), key.slice(2)));
  return isAbsolute(key) ? resolve(key) : null;
}

/** The `workspaces` of the settings: commands per folder, only the entries that hold a command that can run. */
function readWorkspaces(input: Record<string, unknown>): Record<string, WorkspaceScripts> {
  const workspaces: Record<string, WorkspaceScripts> = {};
  const raw = input.workspaces;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return workspaces;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const where = JSON.stringify(key);
    const folder = workspaceFolder(key);
    if (!folder) {
      console.warn(`[sakuban] config.json: ${where} is not a workspace folder: write an absolute path or one starting with ~/, so the entry was left out.`);
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      console.warn(`[sakuban] config.json: ${where} must hold setup and check commands, so the entry was left out.`);
      continue;
    }
    const entry = value as Record<string, unknown>;
    const setup = entry.setup == null ? null : readScript(entry.setup, 'setup', where);
    const check = entry.check == null ? null : readScript(entry.check, 'check', where);
    if (setup || check) workspaces[folder] = { setup, check };
  }
  return workspaces;
}

/** The setup and check commands configured for the workspace at `root`. Neither when none matches. */
export function scriptsFor(user: UserConfig, root: string): WorkspaceScripts {
  // The author may reach the same folder by another way, or spell its name another way on a disk
  // that ignores case: the folder is compared as it really is, never as it was typed.
  const here = physical(root);
  for (const [folder, scripts] of Object.entries(user.workspaces)) {
    if (physical(folder) === here) return scripts;
  }
  return { setup: null, check: null };
}

/**
 * Where a path really is: links followed, and spelled the way the disk spells it. On a file system
 * that ignores case, `SPEC` and `spec` are one folder and must compare as one.
 */
function physical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Whether a folder has markdown in it, directly or one folder down: what a specification folder looks like. */
function holdsMarkdown(folder: string): boolean {
  const markdownIn = (dir: string, deeper: boolean): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    const visible = entries.filter((entry) => !entry.name.startsWith('.')).slice(0, 500);
    if (visible.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))) return true;
    return deeper && visible.some((entry) => entry.isDirectory() && markdownIn(join(dir, entry.name), false));
  };
  return markdownIn(folder, true);
}

/** The folders above `folder`, nearest first, up to and including the root of the repository it is in. Empty when it is in none. */
function upToRepository(folder: string): string[] {
  const above: string[] = [];
  for (let current = dirname(folder); ; current = dirname(current)) {
    above.push(current);
    if (existsSync(join(current, '.git'))) return above;
    if (dirname(current) === current) return [];
  }
}

/**
 * The workspace a folder belongs to: nearly always the folder itself.
 *
 * The one exception is the author pointing Sakuban at a specification folder instead of the
 * project that holds it. Sakuban would look for a specification folder inside it, find none and
 * show an empty document while the chapters sit right there. What the author means is plain, so
 * the project is the workspace.
 *
 * This is only done when all of it holds: the folder has no specification folder of its own, it
 * is not the root of a repository, it has markdown in it, and a folder above it names exactly this
 * folder as its specification folder. A folder above counts when its `sakuban.config.json` says
 * so, looking no higher than the repository the folder is in, or when it is the folder directly
 * above and the specification folder has the usual name.
 *
 * "Above" is where the folder really is, not how its path was written: a link in the path must not
 * lead out of the repository the folder is in and into another one.
 */
export function workspaceFor(folderArg: string): string {
  const folder = resolve(folderArg);
  let own: WorkspaceConfig;
  try {
    own = loadWorkspaceConfig(folder);
  } catch {
    return folder; // its settings are broken: opening it says so
  }
  if (existsSync(join(folder, own.specDir)) || existsSync(join(folder, '.git')) || !holdsMarkdown(folder)) return folder;

  const target = physical(folder);
  const names = (above: string): boolean => {
    try {
      return physical(join(above, loadWorkspaceConfig(above).specDir)) === target;
    } catch {
      return false; // that folder's settings are broken, so it names nothing
    }
  };

  // A project that says where its specification is. A project ends at its repository; without
  // one, only the folder directly above is asked.
  const parent = dirname(target);
  const candidates = upToRepository(target);
  for (const above of candidates.length > 0 ? candidates : [parent]) {
    if (existsSync(join(above, 'sakuban.config.json')) && names(above)) return above;
  }
  // Otherwise the usual layout: a folder named `spec` directly inside its project.
  return names(parent) ? parent : folder;
}

export interface ContextOptions {
  /** The author's Sakuban folder. Defaults to SAKUBAN_HOME, then `~/.sakuban`. */
  home?: string;
  /** Whether this server starts agents or only reads runs. Defaults to starting them. */
  runMode?: RunMode;
}

export function createContext(rootArg: string, options: ContextOptions = {}): ServerContext {
  const root = resolve(rootArg);
  if (!existsSync(root)) throw new Error(`Workspace folder does not exist: ${root}`);
  const home = resolve(options.home ?? process.env.SAKUBAN_HOME ?? join(homedir(), '.sakuban'));
  const config = loadWorkspaceConfig(root);
  const user = loadUserConfig(home);
  const name = basename(root);
  // One folder per workspace, named so a person can find it and unique even when two workspaces share a name.
  const slug = `${name.replace(/[^A-Za-z0-9._-]+/g, '-') || 'workspace'}-${hashText(root).slice(0, 8)}`;
  return {
    root,
    name,
    specDir: config.specDir,
    specPath: join(root, config.specDir),
    dataDir: join(root, '.sakuban'),
    worktreeDir: join(user.worktreeRoot ?? join(home, 'worktrees'), slug),
    stateDir: join(home, 'state', slug),
    home,
    config,
    user,
    scripts: scriptsFor(user, root),
    runMode: options.runMode ?? 'execute',
    bus: createBus(),
    runsAvailability: async () => ({ available: false, reason: 'Runs are not available in this build.' }),
    onChapterRenamed: async () => {},
  };
}

/** Creates `.sakuban/` with an ignore file so nothing inside it is ever staged. */
export function ensureDataDir(ctx: ServerContext): void {
  mkdirSync(ctx.dataDir, { recursive: true });
  const ignore = join(ctx.dataDir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
}
