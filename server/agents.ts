import { execFile } from 'node:child_process';
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { AgentInfo, AgentModel } from '../src/core/types.ts';
import { claudeAdapter, CLAUDE_EFFORTS, CLAUDE_MODELS } from './agents/claude.ts';
import { codexAdapter, CODEX_EFFORTS } from './agents/codex.ts';
import { customAdapter } from './agents/custom.ts';
import { opencodeAdapter } from './agents/opencode.ts';
import { piAdapter, PI_EFFORTS } from './agents/pi.ts';
import type { AgentAdapter, AgentSpec, LaunchInput, LaunchPlan } from './agents/types.ts';
import { HttpError, type AgentConfig, type ServerContext } from './context.ts';
import { isIsolationMode, isolationProblem } from './isolation.ts';
import type { IsolationMode } from '../src/core/types.ts';

export { PI_EFFORTS } from './agents/pi.ts';
export type { AgentAdapter, AgentSpec, LaunchInput, LaunchIsolation } from './agents/types.ts';

function isolationFor(adapter: AgentAdapter, config: AgentConfig): IsolationMode {
  return isIsolationMode(config.isolation) ? config.isolation : adapter.defaultIsolation;
}

const MODE_WORDS: Record<IsolationMode, string> = { off: 'on your machine', container: 'with its tools in a container', sandbox: 'in a sandbox' };

async function isolationReason(ctx: ServerContext, spec: AgentSpec): Promise<string | null> {
  if (!spec.adapter.capabilities.isolation.includes(spec.isolation)) {
    const supported = spec.adapter.capabilities.isolation.map((mode) => `"${mode}"`).join(' or ');
    return `${spec.label} cannot run ${MODE_WORDS[spec.isolation]}. Set its \`isolation\` to ${supported} in your Sakuban settings.`;
  }
  return isolationProblem(ctx, spec.isolation);
}

export type ParserKind = 'claude-stream-json' | 'opencode-json' | 'codex-json' | 'pi-json' | 'text';
export type PromptMode = 'stdin' | 'arg' | 'file';

const BUILTIN_AGENTS: ReadonlyArray<[string, string, AgentAdapter, PromptMode, string[], string[]]> = [
  ['claude', 'Claude Code', claudeAdapter, 'stdin', CLAUDE_MODELS, CLAUDE_EFFORTS],
  ['pi', 'Pi', piAdapter, 'stdin', [], PI_EFFORTS],
  ['opencode', 'opencode', opencodeAdapter, 'arg', [], []],
  ['codex', 'Codex', codexAdapter, 'stdin', [], CODEX_EFFORTS],
];

const BUILTIN_IDS = new Set(BUILTIN_AGENTS.map(([id]) => id));

export function agentSpecs(ctx: ServerContext): AgentSpec[] {
  const user = ctx.user.agents ?? {};
  const specs = BUILTIN_AGENTS.map(([id, fallback, adapter, prompt, staticModels, efforts]): AgentSpec => {
    const config = user[id] ?? {};
    return {
      id,
      label: config.label ?? fallback,
      program: id,
      adapter,
      prompt,
      staticModels,
      efforts,
      config,
      isolation: isolationFor(adapter, config),
    };
  });
  for (const [id, config] of Object.entries(user)) {
    if (BUILTIN_IDS.has(id) || !config || typeof config !== 'object') continue;
    const command = Array.isArray(config.command) ? config.command.filter((part) => typeof part === 'string') : [];
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || command.length === 0) continue;
    const parser: ParserKind =
      config.parser === 'claude-stream-json' || config.parser === 'opencode-json' || config.parser === 'pi-json' || config.parser === 'codex-json'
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

function run(file: string, args: string[], timeoutMs: number, cwd: string, env?: Readonly<Record<string, string>>): Promise<string | null> {
  return new Promise((resolve) => {
    const options = { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) };
    const child = execFile(file, args, options, (error, stdout) => {
      resolve(error ? null : stdout);
    });
    child.stdin?.end();
  });
}

interface Detected {
  info: AgentInfo;
  spec: AgentSpec;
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

  mkdirSync(ctx.stateDir, { recursive: true, mode: 0o700 });
  const runWith = (args: string[], timeoutMs: number) => run(executable, args, timeoutMs, ctx.stateDir, spec.adapter.env);
  const version = spec.adapter.probeVersion ? await spec.adapter.probeVersion(executable, runWith) : null;
  const models = spec.adapter.listModels ? await spec.adapter.listModels(executable, runWith) : spec.staticModels;
  const billingNote = spec.adapter.probeBillingNote ? await spec.adapter.probeBillingNote(executable, runWith) : null;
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

export async function getAgent(ctx: ServerContext, id: unknown): Promise<Detected> {
  const spec = agentSpecs(ctx).find((s) => s.id === id);
  if (!spec) throw new HttpError(400, `Unknown agent: ${String(id).slice(0, 60)}`);
  return detectCached(ctx, spec);
}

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

export function buildLaunch(spec: AgentSpec, input: LaunchInput): LaunchPlan {
  return spec.adapter.buildLaunch(spec, input);
}

export function agentEnv(runId: string, cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PWD: cwd };
  delete env.OLDPWD;
  delete env.INIT_CWD;
  for (const key of [
    'CODEX_THREAD_ID',
    'CODEX_SESSION_ID',
    'CODEX_SANDBOX',
    'CODEX_SANDBOX_NETWORK_DISABLED',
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
