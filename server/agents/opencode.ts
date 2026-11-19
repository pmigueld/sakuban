/**
 * opencode: `opencode run --format json`, with the context on standard input. It reports the
 * session it made rather than taking one, and its standard output drops the final step's usage, so
 * once it exits its own session record is read back for authoritative counts.
 */
import { execFile } from 'node:child_process';
import type { OpencodeParser } from '../runs/parsers.ts';
import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

const MODELS_TTL_MS = 10 * 60_000;
/** Models listed once per executable, because `opencode models` is slow and rarely changes. */
let listedModels: { at: number; executable: string; value: Promise<string[]> } | null = null;

export const opencodeAdapter: AgentAdapter = {
  parser: 'opencode-json',
  capabilities: { resumeSession: true, presetSessionId: false, reportsUsage: true, readBack: true, isolation: ['off'] },
  defaultIsolation: 'off',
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
        value: run(['models'], 30_000).then((out) =>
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
  },

  async readBack({ executable, cwd, env, sessionId, sinceMs, parser }) {
    // The record is opencode's own format. A custom agent that merely prints the same output is
    // never asked for it: it does not have opencode's arguments or its session store.
    if (parser.kind !== 'opencode-json') return 'skipped';
    if (!sessionId || !/^[\w-]{1,200}$/.test(sessionId)) return 'skipped';
    const output = await new Promise<string | null>((resolve) => {
      const child = execFile(
        executable,
        ['session', 'export', '--standalone', sessionId],
        { cwd, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, env },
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
