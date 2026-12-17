import { reportedVersion, toolNotInstalled, type AgentAdapter } from './types.ts';

export const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_DEFAULT_DISALLOWED = ['Bash(git push *)'];

export const claudeAdapter: AgentAdapter = {
  parser: 'claude-stream-json',
  capabilities: { resumeSession: true, presetSessionId: true, reportsUsage: true, readBack: false, isolation: ['off', 'sandbox'] },
  defaultIsolation: 'off',
  defaultModel: () => null,
  notFound: toolNotInstalled,

  async probeVersion(_executable, run) {
    return reportedVersion(await run(['--version'], 10_000));
  },

  buildLaunch(spec, input) {
    const config = spec.config;
    const extra = Array.isArray(config.extraArgs) ? config.extraArgs.filter((a) => typeof a === 'string') : [];
    const allowed = Array.isArray(config.allowedTools) ? config.allowedTools : [];
    const disallowed = Array.isArray(config.disallowedTools) ? config.disallowedTools : CLAUDE_DEFAULT_DISALLOWED;
    if (!input.sessionId) throw new Error('Claude Code runs need a session id');
    const argv = [
      spec.program,
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--setting-sources',
      'user',
      '--permission-mode',
      typeof config.permissionMode === 'string' && config.permissionMode ? config.permissionMode : 'auto',
      '--permission-prompts',
      'none',
      ...(allowed.length > 0 ? ['--allowedTools', ...allowed] : []),
      ...(disallowed.length > 0 ? ['--disallowedTools', ...disallowed] : []),
      ...(input.resume ? ['--resume', input.sessionId] : ['--session-id', input.sessionId]),
      ...(input.model ? ['--model', input.model] : []),
      ...(input.effort ? ['--effort', input.effort] : []),
      ...(input.isolation.mode === 'sandbox' ? ['--strict-mcp-config'] : []),
      ...extra,
    ];
    return { argv, display: [...argv], stdin: true };
  },
};
