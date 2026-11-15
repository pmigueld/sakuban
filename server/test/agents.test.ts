// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { agentSpecs, buildLaunch, type LaunchInput } from '../agents.ts';
import type { AgentConfig } from '../context.ts';
import { makeWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

function specOf(id: string, agents: Record<string, AgentConfig> = {}) {
  const ws = makeWorkspace({ agents });
  cleanups.push(ws.cleanup);
  return agentSpecs(ws.ctx).find((spec) => spec.id === id)!;
}

/** A megabyte and a half: more than any command line can carry. */
const CONTEXT = 'The whole specification. '.repeat(60_000);
const input = (extra: Partial<LaunchInput> = {}): LaunchInput => ({
  model: null,
  effort: null,
  sessionId: null,
  resume: false,
  promptFile: '/runs/x.context.txt',
  prompt: CONTEXT,
  ...extra,
});

describe('opencode', () => {
  it('is given the context on standard input, never on the command line', () => {
    const plan = buildLaunch(specOf('opencode'), input({ model: 'provider/model' }));
    expect(plan.stdin).toBe(true);
    expect(plan.argv.slice(1)).toEqual(['run', '--format', 'json', '--auto', '--standalone', '-m', 'provider/model']);
    expect(plan.display).toEqual(plan.argv);
    expect(plan.argv.join(' ').length).toBeLessThan(200);
  });

  it('continues a session the same way', () => {
    const plan = buildLaunch(specOf('opencode'), input({ resume: true, sessionId: 'ses_abc123' }));
    expect(plan.stdin).toBe(true);
    expect(plan.argv.slice(1)).toEqual(['run', '--format', 'json', '--auto', '--standalone', '--session', 'ses_abc123']);
  });

  it('keeps the author’s own flags, and leaves out --auto when they turned it off', () => {
    const plan = buildLaunch(specOf('opencode', { opencode: { autoApprove: false, extraArgs: ['--agent', 'build'] } }), input());
    expect(plan.argv.slice(1)).toEqual(['run', '--format', 'json', '--standalone', '--agent', 'build']);
    expect(plan.stdin).toBe(true);
  });
});

describe('custom agents', () => {
  it('still get the context as an argument when they ask for it, shown as a placeholder on the record', () => {
    const plan = buildLaunch(specOf('mine', { mine: { label: 'Mine', command: ['mine', '--go'], prompt: 'arg', parser: 'text' } }), input());
    expect(plan.stdin).toBe(false);
    expect(plan.argv).toEqual(['mine', '--go', CONTEXT]);
    expect(plan.display).toEqual(['mine', '--go', '<context>']);
  });
});
