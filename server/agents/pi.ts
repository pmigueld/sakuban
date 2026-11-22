import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

export const PI_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const PI_TOOLS = 'read,bash,edit,write';

const MODELS_TTL_MS = 10 * 60_000;
let listedModels: { at: number; executable: string; value: Promise<string[]> } | null = null;

function parseModelList(output: string): string[] {
  const models: string[] = [];
  for (const line of output.split('\n')) {
    const columns = line.trim().split(/\s{2,}/);
    if (columns.length < 3) continue;
    const [provider, model] = columns;
    if (!provider || !model || provider === 'provider' || model === 'model') continue;
    models.push(`${provider}/${model}`);
  }
  return models;
}

const PROBE_FLAGS = ['--no-approve', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp'];

const PI_SUBSCRIPTION_NOTE =
  "Through Pi, a Claude subscription draws on paid extra usage rather than your plan (Pi's own warning). Claude Code uses the plan.";

export const piAdapter: AgentAdapter = {
  parser: 'pi-json',
  capabilities: { resumeSession: true, presetSessionId: true, reportsUsage: true, readBack: false, isolation: ['off', 'container'] },
  defaultIsolation: 'container',
  defaultModel: () => null,
  notFound: toolNotInstalled,

  async probeVersion(_executable, run) {
    return reportedVersion(await run(['--version'], 10_000));
  },

  async probeBillingNote(_executable, run) {
    const output = await run(['auth', 'check', '--provider', 'anthropic', '--json', '--no-refresh'], 15_000);
    if (!output) return null;
    try {
      const check = JSON.parse(output) as Record<string, unknown>;
      return check.status === 'ready' && check.authType === 'oauth' ? PI_SUBSCRIPTION_NOTE : null;
    } catch {
      return null;
    }
  },

  listModels(executable, run) {
    if (!listedModels || listedModels.executable !== executable || Date.now() - listedModels.at > MODELS_TTL_MS) {
      const value = run(['--list-models', ...PROBE_FLAGS], 30_000).then((out) => parseModelList(out ?? ''));
      listedModels = { at: Date.now(), executable, value };
      void value.then((models) => {
        if (models.length === 0 && listedModels?.value === value) listedModels = null;
      });
    }
    return listedModels.value;
  },

  buildLaunch(spec, input) {
    const config = spec.config;
    const extra = Array.isArray(config.extraArgs) ? config.extraArgs.filter((a) => typeof a === 'string') : [];
    if (!input.sessionId) throw new Error('Pi runs need a session id');
    const argv = [
      spec.program,
      '--mode',
      'json',
      '--no-approve',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
      '--tools',
      PI_TOOLS,
      ...(input.isolation.mode === 'container' ? ['-e', input.isolation.extensionFile] : []),
      ...(input.isolation.mode === 'container'
        ? ['--session-dir', input.isolation.sessionDir]
        : input.isolation.mode === 'off' && input.isolation.sessionDir
          ? ['--session-dir', input.isolation.sessionDir]
          : []),
      ...(input.resume ? ['--session', input.sessionId] : ['--session-id', input.sessionId]),
      ...(input.model ? ['--model', input.model] : []),
      ...(input.effort ? ['--thinking', input.effort] : []),
      ...extra,
    ];
    return { argv, display: [...argv], stdin: true };
  },
};
