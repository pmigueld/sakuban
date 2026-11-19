import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { AgentInfo, AgentModel } from '../src/core/types.ts';
import { claudeAdapter, CLAUDE_EFFORTS, CLAUDE_MODELS } from './agents/claude.ts';
import { customAdapter } from './agents/custom.ts';
import { opencodeAdapter } from './agents/opencode.ts';
import { piAdapter, PI_EFFORTS } from './agents/pi.ts';
import type { AgentAdapter, AgentSpec, LaunchInput, LaunchPlan } from './agents/types.ts';
import { HttpError, type AgentConfig, type ServerContext } from './context.ts';
import { isIsolationMode, isolationProblem } from './isolation.ts';
import type { IsolationMode } from '../src/core/types.ts';

export { CLAUDE_DEFAULT_DISALLOWED, CLAUDE_EFFORTS, CLAUDE_MODELS } from './agents/claude.ts';
export { PI_EFFORTS } from './agents/pi.ts';
export type { AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchIsolation, LaunchPlan } from './agents/types.ts';

/** The author's choice of isolation for an agent, or its adapter's default when they made none. */
function isolationFor(adapter: AgentAdapter, config: AgentConfig): IsolationMode {
  return isIsolationMode(config.isolation) ? config.isolation : adapter.defaultIsolation;
}

const MODE_WORDS: Record<IsolationMode, string> = { off: 'on your machine', container: 'with its tools in a container', sandbox: 'in a sandbox' };

/** Why an agent's runs cannot be isolated as its settings say, or null when they can. */
async function isolationReason(ctx: ServerContext, spec: AgentSpec): Promise<string | null> {
  if (!spec.adapter.capabilities.isolation.includes(spec.isolation)) {
    const supported = spec.adapter.capabilities.isolation.map((mode) => `"${mode}"`).join(' or ');
    return `${spec.label} cannot run ${MODE_WORDS[spec.isolation]}. Set its \`isolation\` to ${supported} in your Sakuban settings.`;
  }
  return isolationProblem(ctx, spec.isolation);
}

export type ParserKind = 'claude-stream-json' | 'opencode-json' | 'pi-json' | 'text';
export type PromptMode = 'stdin' | 'arg' | 'file';

/** Agents Sakuban knows itself: their config overrides flags, and their id is never a custom agent. */
const BUILTIN_AGENTS = new Set(['claude', 'pi', 'opencode']);

/** Built-in agents, then the author's custom agents. Built-in ids in the config override flags only. */
export function agentSpecs(ctx: ServerContext): AgentSpec[] {
  const user = ctx.user.agents ?? {};
  const specs: AgentSpec[] = [
    {
      id: 'claude',
      label: user.claude?.label ?? 'Claude Code',
      program: 'claude',
      adapter: claudeAdapter,
      prompt: 'stdin',
      staticModels: CLAUDE_MODELS,
      efforts: CLAUDE_EFFORTS,
      config: user.claude ?? {},
      isolation: isolationFor(claudeAdapter, user.claude ?? {}),
    },
    {
      id: 'pi',
      label: user.pi?.label ?? 'Pi',
      program: 'pi',
      adapter: piAdapter,
      prompt: 'stdin',
      staticModels: [],
      efforts: PI_EFFORTS,
      config: user.pi ?? {},
      isolation: isolationFor(piAdapter, user.pi ?? {}),
    },
    {
      id: 'opencode',
      label: user.opencode?.label ?? 'opencode',
      program: 'opencode',
      adapter: opencodeAdapter,
      prompt: 'arg',
      staticModels: [],
      efforts: [],
      config: user.opencode ?? {},
      isolation: isolationFor(opencodeAdapter, user.opencode ?? {}),
    },
  ];
  for (const [id, config] of Object.entries(user)) {
    if (BUILTIN_AGENTS.has(id) || !config || typeof config !== 'object') continue;
    const command = Array.isArray(config.command) ? config.command.filter((part) => typeof part === 'string') : [];
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || command.length === 0) continue;
    const parser: ParserKind =
      config.parser === 'claude-stream-json' || config.parser === 'opencode-json' || config.parser === 'pi-json'
        ? config.parser
        : 'text';
    const prompt: PromptMode = config.prompt === 'arg' || config.prompt === 'file' ? config.prompt : 'stdin';
    const adapter = customAdapter(parser);
    specs.push({
      id,
      label: typeof config.label === 'string' && config.label.trim() ? config.label.trim() : id,
      program: command[0],
      adapter,
      prompt,
      staticModels: Array.isArray(config.models) ? config.models.filter((m) => typeof m === 'string') : [],
      efforts: [],
      config: { ...config, command },
      isolation: isolationFor(adapter, config),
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
const detectCache = new WeakMap<ServerContext, Map<string, { at: number; value: Promise<Detected> }>>();

async function detect(ctx: ServerContext, spec: AgentSpec): Promise<Detected> {
  const executable = findExecutable(spec.program);
  const base = {
    id: spec.id,
    label: spec.label,
    efforts: spec.efforts,
    isolation: spec.isolation,
    isolationModes: [...spec.adapter.capabilities.isolation],
  };
  if (!executable) {
    return {
      spec,
      executable: null,
      info: {
        ...base,
        available: false,
        version: null,
        reason: spec.adapter.notFound(spec.program),
        models: toModels(spec.staticModels),
        defaultModel: null,
        billingNote: null,
      },
    };
  }

  // What the agent says about itself is its adapter's business; an agent that says nothing gets
  // the models its config names.
  const runWith = (args: string[], timeoutMs: number) => run(executable, args, timeoutMs);
  const version = spec.adapter.probeVersion ? await spec.adapter.probeVersion(executable, runWith) : null;
  const models = spec.adapter.listModels ? await spec.adapter.listModels(executable, runWith) : spec.staticModels;
  const billingNote = spec.adapter.probeBillingNote ? await spec.adapter.probeBillingNote(executable, runWith) : null;
  // An agent whose runs cannot get their isolation is unavailable: its runs are refused, never
  // started without their boundary.
  const isolation = await isolationReason(ctx, spec);
  return {
    spec,
    executable,
    info: {
      ...base,
      available: isolation === null,
      version,
      reason: isolation,
      models: toModels(models),
      defaultModel: spec.adapter.defaultModel(spec),
      billingNote,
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
  const key = `${spec.id}\0${spec.program}\0${spec.isolation}\0${process.env.PATH ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < VERSION_TTL_MS) return hit.value;
  const value = detect(ctx, spec);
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

/**
 * Builds the command line for one run. Arguments are always separate argv elements (there is never
 * a shell), and placeholders are substituted inside elements only.
 */
export function buildLaunch(spec: AgentSpec, input: LaunchInput): LaunchPlan {
  return spec.adapter.buildLaunch(spec, input);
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
