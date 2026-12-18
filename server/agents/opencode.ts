import { execFile } from 'node:child_process';
import type { OpencodeParser } from '../runs/parsers.ts';
import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

const PROJECT_CONFIG_OFF: Readonly<Record<string, string>> = { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1' };

const MODELS_TTL_MS = 10 * 60_000;
let listedModels: { at: number; executable: string; value: Promise<string[]> } | null = null;

export const opencodeAdapter: AgentAdapter = {
  parser: 'opencode-json',
  capabilities: { resumeSession: true, presetSessionId: false, reportsUsage: true, readBack: true, isolation: ['off'] },
  defaultIsolation: 'off',
  env: PROJECT_CONFIG_OFF,
  defaultModel: () => null,
  notFound: toolNotInstalled,

  async probeVersion(_executable, run) {
    return reportedVersion(await run(['--version'], 10_000));
  },

  listModels(executable, run) {
    if (!listedModels || listedModels.executable !== executable || Date.now() - listedModels.at > MODELS_TTL_MS) {
      listedModels = {
        at: Date.now(),
        executable,
        value: run(['models', '--standalone'], 30_000).then((out) =>
          (out ?? '')
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => /^[\w.@-]+\/\S+$/.test(line))
        ),
      };
    }
    return listedModels.value;
  },

  buildLaunch(spec, input) {
    const config = spec.config;
    const extra = Array.isArray(config.extraArgs) ? config.extraArgs.filter((a) => typeof a === 'string') : [];
    const argv = [
      spec.program,
      'run',
      '--format',
      'json',
      ...(config.autoApprove === false ? [] : ['--auto']),
      '--standalone',
      ...(input.resume && input.sessionId ? ['--session', input.sessionId] : []),
      ...(input.model ? ['-m', input.model] : []),
      ...extra,
    ];
    return { argv, display: [...argv], stdin: true };
  },

  async readBack({ executable, cwd, env, sessionId, sinceMs, parser }) {
    if (parser.kind !== 'opencode-json') return 'skipped';
    if (!sessionId || !/^[\w-]{1,200}$/.test(sessionId)) return 'skipped';
    const output = await new Promise<string | null>((resolve) => {
      const child = execFile(
        executable,
        ['session', 'export', '--standalone', sessionId],
        { cwd, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...env, ...PROJECT_CONFIG_OFF } },
        (error, stdout) => resolve(error ? null : stdout)
      );
      child.stdin?.end();
    });
    if (!output) return 'unreadable';
    try {
      (parser as OpencodeParser).applyExport(JSON.parse(output), sinceMs);
      return 'read';
    } catch {
      return 'unparsable';
    }
  },
};
