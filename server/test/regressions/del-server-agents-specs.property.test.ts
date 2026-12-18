import fc from 'fast-check';
import { describe, expect, it } from 'bun:test';
import type { IsolationMode } from '../../../src/core/types.ts';
import { agentSpecs, type AgentSpec } from '../../agents.ts';
import { claudeAdapter, CLAUDE_EFFORTS, CLAUDE_MODELS } from '../../agents/claude.ts';
import { codexAdapter, CODEX_EFFORTS } from '../../agents/codex.ts';
import { customAdapter } from '../../agents/custom.ts';
import { opencodeAdapter } from '../../agents/opencode.ts';
import { piAdapter, PI_EFFORTS } from '../../agents/pi.ts';
import type { AgentAdapter } from '../../agents/types.ts';
import type { AgentConfig, ServerContext } from '../../context.ts';
import { isIsolationMode } from '../../isolation.ts';

function isolationFor(adapter: AgentAdapter, config: AgentConfig): IsolationMode {
  return isIsolationMode(config.isolation) ? config.isolation : adapter.defaultIsolation;
}

const BEFORE_BUILTINS = new Set(['claude', 'pi', 'opencode', 'codex']);

function specsBefore(user: Record<string, AgentConfig>): AgentSpec[] {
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
    {
      id: 'codex',
      label: user.codex?.label ?? 'Codex',
      program: 'codex',
      adapter: codexAdapter,
      prompt: 'stdin',
      staticModels: [],
      efforts: CODEX_EFFORTS,
      config: user.codex ?? {},
      isolation: isolationFor(codexAdapter, user.codex ?? {}),
    },
  ];
  for (const [id, config] of Object.entries(user)) {
    if (BEFORE_BUILTINS.has(id) || !config || typeof config !== 'object') continue;
    const command = Array.isArray(config.command) ? config.command.filter((part) => typeof part === 'string') : [];
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(id) || command.length === 0) continue;
    const parser =
      config.parser === 'claude-stream-json' || config.parser === 'opencode-json' || config.parser === 'pi-json' || config.parser === 'codex-json'
        ? config.parser
        : 'text';
    const prompt = config.prompt === 'arg' || config.prompt === 'file' ? config.prompt : 'stdin';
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

const shape = (spec: AgentSpec) => ({
  id: spec.id,
  label: spec.label,
  program: spec.program,
  prompt: spec.prompt,
  staticModels: spec.staticModels,
  efforts: spec.efforts,
  isolation: spec.isolation,
  config: spec.config,
  parser: spec.adapter.parser,
  capabilities: spec.adapter.capabilities,
  defaultIsolation: spec.adapter.defaultIsolation,
  defaultModel: spec.adapter.defaultModel(spec),
});

const anyField = fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.integer()));
const setting = fc.oneof(
  fc.constant(null),
  fc.constantFrom(0, 'x', true),
  fc.record({
    label: fc.option(anyField, { nil: undefined }),
    command: fc.option(fc.array(anyField), { nil: undefined }),
    parser: fc.option(fc.constantFrom('text', 'claude-stream-json', 'opencode-json', 'pi-json', 'codex-json', 'nope'), { nil: undefined }),
    prompt: fc.option(fc.constantFrom('stdin', 'arg', 'file', 'nope'), { nil: undefined }),
    models: fc.option(fc.array(anyField), { nil: undefined }),
    isolation: fc.option(fc.constantFrom('off', 'container', 'sandbox', 'vm', 2), { nil: undefined }),
  })
);
const agents = fc.dictionary(fc.string({ maxLength: 4 }), setting, { maxKeys: 6 });

describe('the built-in and custom agent specs', () => {
  it('are the same list, in the same order, for every way of writing the author’s agent settings', () => {
    fc.assert(
      fc.property(agents, (written) => {
        const user = written as Record<string, AgentConfig>;
        const after = agentSpecs({ user: { agents: user } } as unknown as ServerContext);
        expect(after.map(shape)).toEqual(specsBefore(user).map(shape));
      }),
      { numRuns: 100 }
    );
  });
});
