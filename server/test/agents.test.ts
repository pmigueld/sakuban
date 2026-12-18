import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { agentEnv, agentSpecs, buildLaunch, type LaunchInput } from '../agents.ts';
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

describe('Codex', () => {
  const id = '01a28471-dbe7-7d42-abf0-ca1c588324e5';
  function home() {
    const dir = mkdtempSync(join(tmpdir(), 'sakuban-codex-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('removes parent Codex session and sandbox markers', () => {
    const keys = ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED'];
    const previous = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) process.env[key] = 'parent';
      const env = agentEnv('run', FIXTURES);
      for (const key of keys) expect(env[key]).toBeUndefined();
    } finally {
      keys.forEach((key, index) => {
        if (previous[index] === undefined) delete process.env[key];
        else process.env[key] = previous[index];
      });
    }
  });

  it('starts a thread on standard input with approvals off', () => {
    const spec = specOf('codex');
    expect(spec.adapter.capabilities).toEqual({
      resumeSession: true, presetSessionId: false, reportsUsage: true, readBack: true, isolation: ['off'],
    });
    const plan = buildLaunch(spec, input({ model: 'gpt', effort: 'low' }));
    expect(plan.stdin).toBe(true);
    expect(plan.argv).toEqual([
      'codex', 'exec', '--json', '--sandbox', 'workspace-write', '-c', 'approval_policy="never"',
      '-c', 'sandbox_workspace_write.network_access=false', '-m', 'gpt', '-c', 'model_reasoning_effort="low"', '-',
    ]);
    expect(plan.display).toEqual(plan.argv);
    for (const sandbox of ['danger-full-access', 'invalid']) {
      const configured = specOf('codex', { codex: { sandbox } });
      expect(buildLaunch(configured, input()).argv[4]).toBe(sandbox === 'invalid' ? 'workspace-write' : sandbox);
    }
  });

  it('passes the sandbox as a setting on resume and keeps extra arguments separate', () => {
    const spec = specOf('codex', { codex: { sandbox: 'read-only', extraArgs: ['--profile', 'my profile'] } });
    expect(() => buildLaunch(spec, input({ resume: true }))).toThrow('session id');
    const plan = buildLaunch(spec, input({ resume: true, sessionId: id }));
    expect(plan.stdin).toBe(true);
    expect(plan.argv).toEqual([
      'codex', 'exec', 'resume', '--json', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"',
      '--profile', 'my profile', id, '-',
    ]);
  });

  it('lists only visible bundled models and caches only a successful listing', async () => {
    const script = join(home(), 'codex');
    const list = () => specOf('codex').adapter.listModels!(script, async (args, timeout) => {
      expect(timeout).toBe(30_000);
      expect(args).toEqual(['debug', 'models', '--bundled']);
      return Bun.spawnSync([script, ...args]).stdout.toString();
    });
    writeFileSync(script, '#!/bin/sh\necho broken\n', { mode: 0o755 });
    expect(await list()).toEqual([]);
    writeFileSync(script, `#!/bin/sh\necho '{"models":[{"slug":"a","visibility":"list"},{"slug":"b","visibility":"hide"}]}'\n`);
    expect(await list()).toEqual(['a']);
    rmSync(script);
    expect(await list()).toEqual(['a']);
  });

  function read(dir: string, parser: AgentParser, sinceMs: number | null, sessionId = id) {
    return specOf('codex').adapter.readBack!({ executable: 'codex', cwd: dir, env: { CODEX_HOME: dir }, sessionId, sinceMs, parser });
  }

  it('subtracts earlier requests and ignores repeated totals and malformed lines', async () => {
    const dir = home();
    const day = join(dir, 'sessions', '2026', '12', '17');
    mkdirSync(day, { recursive: true });
    const file = join(day, `rollout-time-${id}.jsonl`);
    const timestamp = '2026-12-17T12:00:00Z';
    const since = Date.parse(timestamp);
    const count = (time: string, n: number) => JSON.stringify({
      timestamp: time, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: {
        input_tokens: 50 * n, cached_input_tokens: 30 * n, output_tokens: 10 * n,
        reasoning_output_tokens: n, cache_write_input_tokens: 2 * n, total_tokens: 60 * n,
      } } },
    });
    writeFileSync(file, [
      count('2026-12-17T11:00:00Z', 2), 'broken',
      JSON.stringify({ timestamp, type: 'turn_context', payload: { model: 'gpt' } }),
      count(timestamp, 3), count(timestamp, 3),
      JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'token_count', info: null } }),
    ].join('\n'));
    const parser = createParser('codex-json');
    expect(await read(dir, parser, null)).toBe('read');
    expect(parser.usage()).toMatchObject({ inputTokens: 60, outputTokens: 30, turns: 2 });
    const start = (time: string) => JSON.stringify({ timestamp: time, type: 'event_msg', payload: { type: 'task_started' } });
    writeFileSync(file, [
      start('2026-12-17T11:59:59Z'),
      count('2026-12-17T11:59:59.950Z', 2),
      start(timestamp),
      JSON.stringify({ timestamp, type: 'turn_context', payload: { model: 'gpt' } }),
      count(timestamp, 3), count(timestamp, 3),
    ].join('\n'));
    expect(await read(dir, parser, since - 250)).toBe('read');
    expect(parser.resolvedModel).toBe('gpt');
    expect(parser.usage()).toMatchObject({
      inputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 2, outputTokens: 10, reasoningTokens: 1, turns: 1, complete: true,
    });
    writeFileSync(file, 'broken');
    expect(await read(dir, parser, since + 1)).toBe('unparsable');
    expect(parser.usage().inputTokens).toBeNull();
  });

  it('reads an archived turn without counts and keeps only its model', async () => {
    const dir = home();
    const archive = join(dir, 'archived_sessions');
    mkdirSync(archive);
    writeFileSync(join(archive, `rollout-time-${id}.jsonl`), [
      '{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"total_tokens":10}}}}',
      '{"type":"event_msg","payload":{"type":"task_started"}}',
      '{"type":"turn_context","payload":{"model":"new-model"}}',
    ].join('\n'));
    const parser = createParser('codex-json');
    parser.feed('{"type":"turn.completed","usage":{"input_tokens":10}}');
    expect(await read(dir, parser, 1)).toBe('read');
    expect(parser.resolvedModel).toBe('new-model');
    expect(parser.usage()).toMatchObject({ inputTokens: null, outputTokens: null, turns: null, complete: false });
  });

  it('discards stream counts only for a continuation when the record is missing', async () => {
    const dir = home();
    const parser = createParser('codex-json');
    for (const line of readFileSync(join(FIXTURES, 'codex-resumed.jsonl'), 'utf8').split('\n')) parser.feed(line);
    expect(await read(dir, parser, 1, '../bad')).toBe('skipped');
    expect(await read(dir, parser, null)).toBe('unreadable');
    expect(parser.usage().inputTokens).toBe(6576);
    expect(await read(dir, parser, 1)).toBe('unreadable');
    expect(parser.usage()).toMatchObject({ inputTokens: null, complete: false });
  });
});
