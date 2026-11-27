import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { hashText } from '../src/core/hash.ts';
import type { IsolationMode, RunMode, RunsAvailability, ServerEvent } from '../src/core/types.ts';
import type { RepoInfo } from './git.ts';

export interface AgentConfig {
  label?: string;
  permissionMode?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  autoApprove?: boolean;
  extraArgs?: string[];
  command?: string[];
  prompt?: 'stdin' | 'arg' | 'file';
  parser?: 'text' | 'claude-stream-json' | 'opencode-json' | 'pi-json';
  models?: string[];
  isolation?: IsolationMode;
}

export interface ContainerConfig {
  image: string;
  docker: string | null;
}

export interface SandboxConfig {
  memory: string | null;
  cpus: number | null;
  sbx: string | null;
}

export const DEFAULT_CONTAINER_IMAGE = 'node:24-bookworm';

export interface WorkspaceConfig {
  specDir: string;
  maxParallelRuns: number;
}

export interface ScriptConfig {
  command: string[];
  timeoutMinutes: number;
}

export interface WorkspaceScripts {
  setup: ScriptConfig | null;
  check: ScriptConfig | null;
}

export interface UserConfig {
  agents: Record<string, AgentConfig>;
  worktreeRoot: string | null;
  runTimeoutMinutes: number;
  workspaces: Record<string, WorkspaceScripts>;
  container: ContainerConfig;
  sandbox: SandboxConfig;
}

export type Listener = (event: ServerEvent) => void;

export interface EventBus {
  publish(event: ServerEvent): void;
  subscribe(listener: Listener): () => void;
}

export interface ServerContext {
  root: string;
  name: string;
  specDir: string;
  specPath: string;
  dataDir: string;
  worktreeDir: string;
  stateDir: string;
  home: string;
  config: WorkspaceConfig;
  user: UserConfig;
  scripts: WorkspaceScripts;
  runMode: RunMode;
  bus: EventBus;
  runsAvailability: (repo: RepoInfo | null, options?: { passive?: boolean }) => Promise<RunsAvailability>;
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
        } catch {}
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

function absolutePath(value: unknown): string | null {
  return typeof value === 'string' && isAbsolute(value) ? value : null;
}

function readContainer(input: Record<string, unknown>): ContainerConfig {
  const raw = input.container && typeof input.container === 'object' ? (input.container as Record<string, unknown>) : {};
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

const SCRIPT_DEFAULTS = { setup: 15, check: 30 } as const;
const MAX_SCRIPT_MINUTES = 35_791;

type ScriptKind = keyof typeof SCRIPT_DEFAULTS;

function commandProblem(command: unknown): string | null {
  if (!Array.isArray(command) || command.length === 0) return 'must be a non-empty list of strings';
  if (!command.every((part) => typeof part === 'string' && part !== '')) return 'must be a list of non-empty strings';
  if (command.some((part) => part.includes('\0') || /[\r\n]/.test(part))) return 'must not contain a NUL or a line break';
  if ((command[0] as string).startsWith('-')) return 'must start with the program, not with an option';
  return null;
}

function readScript(value: unknown, kind: ScriptKind, where: string): ScriptConfig | null {
  const entry = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const command = entry ? entry.command : value;
  const timeoutMinutes = entry && entry.timeoutMinutes !== undefined ? entry.timeoutMinutes : SCRIPT_DEFAULTS[kind];
  const problem = commandProblem(command);
  if (problem) {
    console.warn(`[sakuban] config.json: ${where}: ${kind} ${problem}, so it was left out.`);
    return null;
  }
  if (typeof timeoutMinutes !== 'number' || !Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes > MAX_SCRIPT_MINUTES) {
    console.warn(`[sakuban] config.json: ${where}: ${kind} timeoutMinutes must be a number of minutes greater than 0 and at most ${MAX_SCRIPT_MINUTES}, so it was left out.`);
    return null;
  }
  return { command: [...(command as string[])], timeoutMinutes };
}

function workspaceFolder(key: string): string | null {
  if (key.startsWith('~/')) return resolve(join(homedir(), key.slice(2)));
  return isAbsolute(key) ? resolve(key) : null;
}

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

export function scriptsFor(user: UserConfig, root: string): WorkspaceScripts {
  const here = physical(root);
  for (const [folder, scripts] of Object.entries(user.workspaces)) {
    if (physical(folder) === here) return scripts;
  }
  return { setup: null, check: null };
}

function physical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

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

function upToRepository(folder: string): string[] {
  const above: string[] = [];
  for (let current = dirname(folder); ; current = dirname(current)) {
    above.push(current);
    if (existsSync(join(current, '.git'))) return above;
    if (dirname(current) === current) return [];
  }
}

export function workspaceFor(folderArg: string): string {
  const folder = resolve(folderArg);
  let own: WorkspaceConfig;
  try {
    own = loadWorkspaceConfig(folder);
  } catch {
    return folder;
  }
  if (existsSync(join(folder, own.specDir)) || existsSync(join(folder, '.git')) || !holdsMarkdown(folder)) return folder;

  const target = physical(folder);
  const names = (above: string): boolean => {
    try {
      return physical(join(above, loadWorkspaceConfig(above).specDir)) === target;
    } catch {
      return false;
    }
  };

  const parent = dirname(target);
  const candidates = upToRepository(target);
  for (const above of candidates.length > 0 ? candidates : [parent]) {
    if (existsSync(join(above, 'sakuban.config.json')) && names(above)) return above;
  }
  return names(parent) ? parent : folder;
}

export interface ContextOptions {
  home?: string;
  runMode?: RunMode;
}

export function createContext(rootArg: string, options: ContextOptions = {}): ServerContext {
  const root = resolve(rootArg);
  if (!existsSync(root)) throw new Error(`Workspace folder does not exist: ${root}`);
  const home = resolve(options.home ?? process.env.SAKUBAN_HOME ?? join(homedir(), '.sakuban'));
  const config = loadWorkspaceConfig(root);
  const user = loadUserConfig(home);
  const name = basename(root);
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
    runsAvailability: async () => ({ available: false, reason: 'Runs are not available in this build.', blocker: 'unsupported' }),
    onChapterRenamed: async () => {},
  };
}

export function ensureDataDir(ctx: ServerContext): void {
  mkdirSync(ctx.dataDir, { recursive: true });
  const ignore = join(ctx.dataDir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
}
