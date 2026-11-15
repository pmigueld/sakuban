import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { AgentInfo, AgentModel } from '../src/core/types.ts';
import { HttpError, type AgentConfig, type ServerContext } from './context.ts';

export type ParserKind = 'claude-stream-json' | 'opencode-json' | 'text';
export type PromptMode = 'stdin' | 'arg' | 'file';

/** Everything needed to start one agent, resolved from built-in defaults and the author's config. */
export interface AgentSpec {
  id: string;
  label: string;
  builtin: 'claude' | 'opencode' | null;
  /** Executable name (looked up on PATH) or absolute path. */
  program: string;
  parser: ParserKind;
  prompt: PromptMode;
  /** Whether a finished run can be continued in the same agent session. */
  canResume: boolean;
  staticModels: string[];
  efforts: string[];
  config: AgentConfig;
}

export const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CLAUDE_DEFAULT_DISALLOWED = ['Bash(git push *)'];

/** Built-in agents, then the author's custom agents. Built-in ids in the config override flags only. */
export function agentSpecs(ctx: ServerContext): AgentSpec[] {
  const user = ctx.user.agents ?? {};
  const specs: AgentSpec[] = [
    {
      id: 'claude',
      label: user.claude?.label ?? 'Claude Code',
      builtin: 'claude',
      program: 'claude',
      parser: 'claude-stream-json',
      prompt: 'stdin',
      canResume: true,
      staticModels: CLAUDE_MODELS,
      efforts: CLAUDE_EFFORTS,
      config: user.claude ?? {},
    },
    {
      id: 'opencode',
      label: user.opencode?.label ?? 'opencode',
      builtin: 'opencode',
      program: 'opencode',
      parser: 'opencode-json',
      prompt: 'arg',
      canResume: true,
      staticModels: [],
      efforts: [],
      config: user.opencode ?? {},
    },
  ];
  for (const [id, config] of Object.entries(user)) {
    if (id === 'claude' || id === 'opencode' || !config || typeof config !== 'object') continue;
    const command = Array.isArray(config.command) ? config.command.filter((part) => typeof part === 'string') : [];
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || command.length === 0) continue;
    const parser: ParserKind =
      config.parser === 'claude-stream-json' || config.parser === 'opencode-json' ? config.parser : 'text';
    const prompt: PromptMode = config.prompt === 'arg' || config.prompt === 'file' ? config.prompt : 'stdin';
    specs.push({
      id,
      label: typeof config.label === 'string' && config.label.trim() ? config.label.trim() : id,
      builtin: null,
      program: command[0],
      parser,
      prompt,
      canResume: false,
      staticModels: Array.isArray(config.models) ? config.models.filter((m) => typeof m === 'string') : [],
      efforts: [],
      config: { ...config, command },
    });
  }
  return specs;
}

/** Finds an executable the way a shell would: an absolute path as given, otherwise on PATH. */
export function findExecutable(program: string, path = process.env.PATH ?? ''): string | null {
  const usable = (file: string) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (program.includes('/')) return isAbsolute(program) && usable(program) ? program : null;
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, program);
    if (usable(candidate)) return candidate;
  }
  return null;
}

function run(file: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
    child.stdin?.end();
  });
}

interface Detected {
  info: AgentInfo;
  spec: AgentSpec;
  /** Absolute path of the executable, when found. */
  executable: string | null;
}

const VERSION_TTL_MS = 60_000;
const MODELS_TTL_MS = 10 * 60_000;
const detectCache = new WeakMap<ServerContext, Map<string, { at: number; value: Promise<Detected> }>>();
let opencodeModels: { at: number; executable: string; value: Promise<string[]> } | null = null;

async function detect(spec: AgentSpec): Promise<Detected> {
  const executable = findExecutable(spec.program);
  const base = {
    id: spec.id,
    label: spec.label,
    efforts: spec.efforts,
  };
  if (!executable) {
    const reason = spec.builtin
      ? `\`${spec.program}\` was not found on PATH. Install it, or start Sakuban from a shell where it is available.`
      : `\`${spec.program}\` (from your Sakuban config) was not found.`;
    return {
      spec,
      executable: null,
      info: { ...base, available: false, version: null, reason, models: toModels(spec.staticModels), defaultModel: null },
    };
  }

  let version: string | null = null;
  let models = spec.staticModels;
  if (spec.builtin) {
    const out = await run(executable, ['--version'], 10_000);
    version = out?.match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0] ?? null;
  }
  if (spec.builtin === 'opencode') {
    if (!opencodeModels || opencodeModels.executable !== executable || Date.now() - opencodeModels.at > MODELS_TTL_MS) {
      opencodeModels = {
        at: Date.now(),
        executable,
        value: run(executable, ['models'], 30_000).then((out) =>
          (out ?? '')
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => /^[\w.@-]+\/\S+$/.test(line))
        ),
      };
    }
    models = await opencodeModels.value;
  }
  return {
    spec,
    executable,
    info: {
      ...base,
      available: true,
      version,
      reason: null,
      models: toModels(models),
      defaultModel: spec.builtin ? null : (models[0] ?? null),
    },
  };
}

function toModels(ids: string[]): AgentModel[] {
  return ids.map((id) => ({ id, label: id }));
}

function detectCached(ctx: ServerContext, spec: AgentSpec): Promise<Detected> {
  let cache = detectCache.get(ctx);
  if (!cache) {
    cache = new Map();
    detectCache.set(ctx, cache);
  }
  const key = `${spec.id}\0${spec.program}\0${process.env.PATH ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < VERSION_TTL_MS) return hit.value;
  const value = detect(spec);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

export async function listAgents(ctx: ServerContext): Promise<AgentInfo[]> {
  return Promise.all(agentSpecs(ctx).map(async (spec) => (await detectCached(ctx, spec)).info));
}

/** The agent with this id, detected. Throws 400 for an unknown id. */
export async function getAgent(ctx: ServerContext, id: unknown): Promise<Detected> {
  const spec = agentSpecs(ctx).find((s) => s.id === id);
  if (!spec) throw new HttpError(400, `Unknown agent: ${String(id).slice(0, 60)}`);
  return detectCached(ctx, spec);
}

/** Model ids are passed through unchanged, but may never be mistaken for a flag. */
export function validateModel(model: unknown): string | null {
  if (model === null || model === undefined || model === '') return null;
  if (typeof model !== 'string' || model.length > 200 || /[\0\r\n]/.test(model) || model.trim() !== model || model.startsWith('-')) {
    throw new HttpError(400, 'model must be a model id (it may not start with "-" or contain line breaks)');
  }
  return model;
}

export function validateEffort(spec: AgentSpec, effort: unknown): string | null {
  if (effort === null || effort === undefined || effort === '') return null;
  if (typeof effort !== 'string' || !spec.efforts.includes(effort)) {
    const allowed = spec.efforts.length > 0 ? `one of ${spec.efforts.join(', ')}` : 'not supported by this agent';
    throw new HttpError(400, `effort for ${spec.label} is ${allowed}`);
  }
  return effort;
}

export interface LaunchInput {
  model: string | null;
  effort: string | null;
  /** Session to create (Claude Code) or continue. */
  sessionId: string | null;
  /** True to continue `sessionId` instead of starting a session. */
  resume: boolean;
  /** Absolute path of the file holding what the agent is given. */
  promptFile: string;
  /** What the agent is given: the compiled context, or a continuation note. */
  prompt: string;
}

export interface LaunchPlan {
  /** Program and arguments, exactly as spawned. */
  argv: string[];
  /** The same, with the prompt replaced by a placeholder: what is recorded on the run. */
  display: string[];
  /** Feed the prompt file on standard input. */
  stdin: boolean;
}

const PROMPT_PLACEHOLDER = '<context>';

/**
 * Builds the command line for one run. Arguments are always separate argv elements (there is never
 * a shell), and placeholders are substituted inside elements only.
 */
export function buildLaunch(spec: AgentSpec, input: LaunchInput): LaunchPlan {
  const config = spec.config;
  const extra = Array.isArray(config.extraArgs) ? config.extraArgs.filter((a) => typeof a === 'string') : [];

  if (spec.builtin === 'claude') {
    const allowed = Array.isArray(config.allowedTools) ? config.allowedTools : [];
    const disallowed = Array.isArray(config.disallowedTools) ? config.disallowedTools : CLAUDE_DEFAULT_DISALLOWED;
    if (!input.sessionId) throw new Error('Claude Code runs need a session id');
    const argv = [
      spec.program,
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      typeof config.permissionMode === 'string' && config.permissionMode ? config.permissionMode : 'auto',
      '--permission-prompts',
      'none',
      ...(allowed.length > 0 ? ['--allowedTools', ...allowed] : []),
      ...(disallowed.length > 0 ? ['--disallowedTools', ...disallowed] : []),
      ...(input.resume ? ['--resume', input.sessionId] : ['--session-id', input.sessionId]),
      ...(input.model ? ['--model', input.model] : []),
      ...(input.effort ? ['--effort', input.effort] : []),
      ...extra,
    ];
    return { argv, display: [...argv], stdin: true };
  }

  if (spec.builtin === 'opencode') {
    const argv = [
      spec.program,
      'run',
      '--format',
      'json',
      ...(config.autoApprove === false ? [] : ['--auto']),
      // A private server per run: parallel runs never share one, and each runs in its own worktree.
      '--standalone',
      ...(input.resume && input.sessionId ? ['--session', input.sessionId] : []),
      ...(input.model ? ['-m', input.model] : []),
      ...extra,
    ];
    // No message argument: `opencode run` then reads its message from standard input, which is how
    // the context goes in, as it does for Claude Code. As an argument it would be limited by the
    // operating system (about 128 KB for one argument on Linux) and readable in the process list.
    return { argv, display: [...argv], stdin: true };
  }

  // Custom agent.
  const template = config.command ?? [spec.program];
  const model = input.model ?? spec.staticModels[0] ?? null;
  if (model === null && template.some((part) => part.includes('{model}'))) {
    throw new HttpError(400, `${spec.label} needs a model`);
  }
  const fill = (part: string) => part.split('{model}').join(model ?? '').split('{promptFile}').join(input.promptFile);
  const argv = template.map(fill);
  const display = [...argv];
  if (spec.prompt === 'arg') {
    argv.push(input.prompt);
    display.push(PROMPT_PLACEHOLDER);
  }
  return { argv: [...argv, ...extra], display: [...display, ...extra], stdin: spec.prompt === 'stdin' };
}

/**
 * Environment for an agent: the author's own, minus the markers a parent Claude Code session sets,
 * which would make the agent think it is nested inside another session (or inherit its effort).
 *
 * `PWD` is set to the directory the agent is started in. A child process inherits the server's
 * `PWD` unless told otherwise, and some agents (opencode among them) trust that variable over their
 * real working directory: left alone, they would work in the folder Sakuban was launched from
 * instead of the run's worktree.
 */
export function agentEnv(runId: string, cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PWD: cwd };
  delete env.OLDPWD;
  delete env.INIT_CWD;
  for (const key of [
    'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
    'CLAUDE_CODE_SSE_PORT',
    'CLAUDE_CODE_EXECPATH',
    'CLAUDE_PID',
    'CLAUDE_EFFORT',
  ]) {
    delete env[key];
  }
  env.SAKUBAN_RUN_ID = runId;
  return env;
}
