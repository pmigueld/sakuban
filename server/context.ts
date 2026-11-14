import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { hashText } from '../src/core/hash.ts';
import type { ServerEvent } from '../src/core/types.ts';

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
  parser?: 'text' | 'claude-stream-json' | 'opencode-json';
  models?: string[];
}

/** `sakuban.config.json` in the workspace. Nothing in it can run a command. */
export interface WorkspaceConfig {
  specDir: string;
  maxParallelRuns: number;
}

/** `config.json` in the author's Sakuban folder (`~/.sakuban` unless SAKUBAN_HOME is set). */
export interface UserConfig {
  agents: Record<string, AgentConfig>;
  /** Folder that holds run worktrees for every workspace. */
  worktreeRoot: string | null;
  /** Minutes a run may take before it is stopped. */
  runTimeoutMinutes: number;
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

export function loadUserConfig(home: string): UserConfig {
  const defaults: UserConfig = { agents: {}, worktreeRoot: null, runTimeoutMinutes: 90 };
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
  return { agents, worktreeRoot, runTimeoutMinutes };
}

export interface ContextOptions {
  /** The author's Sakuban folder. Defaults to SAKUBAN_HOME, then `~/.sakuban`. */
  home?: string;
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
