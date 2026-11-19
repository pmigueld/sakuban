/**
 * Pi: `pi --mode json`, with the context on standard input. It takes a session id from Sakuban
 * when it starts and can continue one, and its JSON stream reports token usage as it goes, so
 * nothing is read back after it exits.
 *
 * The switches that would let the folder it runs in load its own Pi extensions, skills, prompt
 * templates or instruction files are off: a workspace must never change what a run executes. The
 * tools are an allowlist for the same reason.
 */
import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

export const PI_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The only built-in tools a run gets: reading, running, and changing files. */
const PI_TOOLS = 'read,bash,edit,write';

const MODELS_TTL_MS = 10 * 60_000;
/** Models listed once per executable, because `pi --list-models` loads model catalogs. */
let listedModels: { at: number; executable: string; value: Promise<string[]> } | null = null;

/**
 * What `pi --list-models` says, as model ids: a table of fixed two-space columns whose first two
 * are provider and model (cli/list-models.ts in Pi). A row also carries context, max-out,
 * thinking and images, so a line with only one or two columns is not a model: that drops the
 * header row, the line printed when nothing matches, and any warning a startup writes.
 */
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

/** The flags that keep a model listing from loading or running anything the folder supplies. */
const PROBE_FLAGS = ['--no-approve', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp'];

/**
 * Pi's own warning about how a Claude subscription is billed through it. Shown when Pi is signed
 * in with a subscription, which is what its `auth check` reports as an OAuth credential.
 */
const PI_SUBSCRIPTION_NOTE =
  "Through Pi, a Claude subscription draws on paid extra usage rather than your plan (Pi's own warning). Claude Code uses the plan.";

export const piAdapter: AgentAdapter = {
  parser: 'pi-json',
  capabilities: { resumeSession: true, presetSessionId: true, reportsUsage: true, readBack: false, isolation: ['off', 'container'] },
  // Pi's tools can be sent into a container while Pi itself stays on the machine (see isolation.ts).
  defaultIsolation: 'container',
  defaultModel: () => null,
  notFound: toolNotInstalled,

  async probeVersion(_executable, run) {
    return reportedVersion(await run(['--version'], 10_000));
  },

  /**
   * `pi auth check` says whether a provider is ready and which kind of credential it resolves;
   * only a subscription sign-in gets Pi's warning about paying beyond the plan.
   */
  async probeBillingNote(_executable, run) {
    // --no-refresh: asking how a sign-in is billed must not spend the credential store or the network.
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
      // A failed or empty listing is not the answer to remember: signing in, or a moment's
      // trouble passing, would otherwise hide every model for ten minutes.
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
      // The folder must not supply what the run executes or what the model is told.
      '--no-approve',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
      '--tools',
      PI_TOOLS,
      // In a container run Pi itself stays on the machine and this extension sends its tools into
      // the run's container. An explicit extension still loads under --no-extensions.
      ...(input.isolation.mode === 'container' ? ['-e', input.isolation.extensionFile] : []),
      // Always chosen by Sakuban: left out, Pi would take the folder from its startup settings,
      // which include the workspace's .pi/settings.json.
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
    // No message argument: without one Pi reads its prompt from standard input, which is how the
    // context goes in. As an argument it would be limited by the operating system (about 128 KB
    // for one argument on Linux) and readable in the process list.
    return { argv, display: [...argv], stdin: true };
  },
};
