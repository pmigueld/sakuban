// @vitest-environment node
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentSpecs, buildLaunch, type AgentSpec, type LaunchInput } from '../../agents.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

let ws: TestWorkspace;
const custom: TestWorkspace[] = [];

function specOf(id: string): AgentSpec {
  return agentSpecs(ws.ctx).find((spec) => spec.id === id)!;
}

beforeAll(() => {
  ws = makeWorkspace();
  custom.push(makeWorkspace({ agents: { mine: { label: 'Mine', command: ['mine', '--go'], prompt: 'arg', parser: 'text' } } }));
  custom.push(makeWorkspace({ agents: { mine: { label: 'Mine', command: ['mine', '--go'], prompt: 'stdin', parser: 'text' } } }));
});

afterAll(() => {
  ws.cleanup();
  for (const made of custom) made.cleanup();
});

const context = (size: number) => 'The whole specification. '.repeat(Math.ceil(size / 25)).slice(0, size);

const launch = (prompt: string, extra: Partial<LaunchInput> = {}): LaunchInput => ({
  model: null,
  effort: null,
  sessionId: 'sess-0001',
  resume: false,
  promptFile: '/runs/x.context.txt',
  prompt,
  isolation: { mode: 'off' },
  ...extra,
});

describe('give opencode its context on standard input (6d14508)', () => {
  it('never puts the context on the command line, however large it is', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.boolean(), fc.constantFrom<string | null>(null, 'provider/model'), (size, resume, model) => {
        const prompt = context(size);
        const plan = buildLaunch(specOf('opencode'), launch(prompt, { resume, model }));
        expect(plan.stdin).toBe(true);
        expect(plan.argv).not.toContain(prompt);
        expect(plan.argv.join(' ')).not.toContain(prompt);
        expect(plan.display).not.toContain(prompt);
        expect(plan.argv.join(' ').length).toBeLessThan(200);
      }),
      { numRuns: 30 }
    );
  });

  it('keeps a custom agent’s context an argument exactly when its own settings ask for it', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 200 }), fc.constantFrom('stdin' as const, 'arg' as const), (size, promptMode) => {
        const spec = agentSpecs(promptMode === 'arg' ? custom[0].ctx : custom[1].ctx).find((s) => s.id === 'mine')!;
        const prompt = context(size);
        const plan = buildLaunch(spec, launch(prompt));
        if (promptMode === 'arg') {
          expect(plan.stdin).toBe(false);
          expect(plan.argv).toContain(prompt);
          expect(plan.display).not.toContain(prompt);
        } else {
          expect(plan.stdin).toBe(true);
          expect(plan.argv).not.toContain(prompt);
        }
      }),
      { numRuns: 10 }
    );
  });
});

describe('never offer a Pi continuation whose session was not saved (1167cc0)', () => {
  const folder = fc
    .array(fc.stringMatching(/^[a-z][a-z0-9._-]{0,9}$/), { minLength: 1, maxLength: 4 })
    .map((parts) => `/${parts.join('/')}`);

  it('always tells Pi where Sakuban keeps its sessions, with or without isolation', () => {
    fc.assert(
      fc.property(folder, fc.boolean(), (sessionDir, resume) => {
        const off = buildLaunch(specOf('pi'), launch('ctx', { resume, isolation: { mode: 'off', sessionDir } }));
        expect(off.argv.filter((arg) => arg === '--session-dir')).toHaveLength(1);
        expect(off.argv[off.argv.indexOf('--session-dir') + 1]).toBe(sessionDir);
        const container = buildLaunch(specOf('pi'), launch('ctx', { resume, isolation: { mode: 'container', extensionFile: '/state/tools.mjs', sessionDir } }));
        expect(container.argv[container.argv.indexOf('--session-dir') + 1]).toBe(sessionDir);
      }),
      { numRuns: 30 }
    );
  });

  it('invents no session folder when Sakuban gave it none', () => {
    fc.assert(
      fc.property(fc.boolean(), (resume) => {
        const plan = buildLaunch(specOf('pi'), launch('ctx', { resume, isolation: { mode: 'off' } }));
        expect(plan.argv).not.toContain('--session-dir');
      }),
      { numRuns: 10 }
    );
  });
});
