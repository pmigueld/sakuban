// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentSpecs, buildLaunch, type LaunchInput } from '../agents.ts';
import { opencodeAdapter } from '../agents/opencode.ts';
import type { AgentConfig } from '../context.ts';
import { createParser, type AgentParser } from '../runs/parsers.ts';
import { FIXTURES, makeWorkspace } from './helpers.ts';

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
  isolation: { mode: 'off' },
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

describe('adapters', () => {
  it('each built-in agent declares what it can do', () => {
    expect(specOf('claude').adapter.capabilities).toEqual({
      resumeSession: true,
      presetSessionId: true,
      reportsUsage: true,
      readBack: false,
      isolation: ['off', 'sandbox'],
    });
    expect(specOf('opencode').adapter.capabilities).toEqual({
      resumeSession: true,
      presetSessionId: false,
      reportsUsage: true,
      readBack: true,
      isolation: ['off'],
    });
  });

  it('runs of each agent are isolated as the author says, or as its adapter defaults to', () => {
    expect(specOf('claude').isolation).toBe('off');
    expect(specOf('opencode').isolation).toBe('off');
    expect(specOf('claude', { claude: { isolation: 'sandbox' } }).isolation).toBe('sandbox');
    // Anything else is not a choice, and the default stands.
    expect(specOf('claude', { claude: { isolation: 'vm' as never } }).isolation).toBe('off');
  });

  it('a custom agent declares nothing, whatever its parser', () => {
    const spec = specOf('mine', { mine: { label: 'Mine', command: ['mine'], parser: 'opencode-json' } });
    expect(spec.adapter.parser).toBe('opencode-json');
    expect(spec.adapter.capabilities).toEqual({
      resumeSession: false,
      presetSessionId: false,
      reportsUsage: false,
      readBack: false,
      isolation: ['off'],
    });
    // Printing opencode's format does not let it be read back with opencode's arguments.
    expect(spec.adapter.readBack).toBeUndefined();
  });

  it('are what the engine asks: it names no agent and no agent trait of its own', () => {
    const dir = join(import.meta.dirname, '..', 'runs');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/\bbuiltin\b|\bcanResume\b|=== 'claude'|=== 'opencode'/);
    }
  });
});

describe('opencode’s session record', () => {
  /** A stand-in for the `opencode` executable, answering whatever the fake body says. */
  function fakeOpencode(body: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'sakuban-opencode-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'opencode');
    writeFileSync(script, `#!/bin/sh\n${body}\n`);
    chmodSync(script, 0o755);
    return script;
  }

  const readBack = (executable: string, parser: AgentParser = createParser('opencode-json'), sessionId: string | null = 'ses_export') =>
    opencodeAdapter.readBack!({ executable, cwd: FIXTURES, env: process.env, sessionId, sinceMs: null, parser });

  it('replaces the output’s counts with the session’s own totals', async () => {
    const parser = createParser('opencode-json');
    const executable = fakeOpencode(`cat "${join(FIXTURES, 'opencode-export.json')}"`);
    expect(await readBack(executable, parser)).toBe('read');
    expect(parser.usage()).toMatchObject({ inputTokens: 9287, outputTokens: 54, complete: true });
  });

  it('says when the record could not be read or parsed', async () => {
    expect(await readBack(fakeOpencode('exit 1'))).toBe('unreadable');
    expect(await readBack(fakeOpencode(`echo 'not json'`))).toBe('unparsable');
  });

  it('skips when there is no session to read or the output was not opencode’s', async () => {
    expect(await readBack(fakeOpencode('exit 1'), createParser('opencode-json'), null)).toBe('skipped');
    expect(await readBack(fakeOpencode('exit 1'), createParser('opencode-json'), 'bad id')).toBe('skipped');
    expect(await readBack(fakeOpencode('exit 1'), createParser('text'))).toBe('skipped');
    expect(await readBack(fakeOpencode('exit 1'), createParser('claude-stream-json'))).toBe('skipped');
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
