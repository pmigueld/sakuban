// @vitest-environment node
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentSpecs, buildLaunch, PI_EFFORTS, type LaunchInput } from '../agents.ts';
import { piAdapter } from '../agents/pi.ts';
import type { AgentConfig } from '../context.ts';
import { parseAll } from '../runs/parsers.ts';
import { FIXTURES, makeWorkspace } from './helpers.ts';

const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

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

const input = (extra: Partial<LaunchInput> = {}): LaunchInput => ({
  model: null,
  effort: null,
  sessionId: 'sess-pi-0001',
  resume: false,
  promptFile: '/runs/x.context.txt',
  prompt: 'The whole specification.',
  isolation: { mode: 'off' },
  ...extra,
});

/** What a fixture's assistant messages report, summed the way Pi's own message_end records it. */
function reportedTotals(output: string) {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, messages: 0 };
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as { type?: string; message?: Record<string, unknown> };
    const message = record.message;
    if (record.type !== 'message_end' || message?.role !== 'assistant') continue;
    const usage = (message.usage ?? {}) as Record<string, number>;
    const cost = (usage.cost ?? {}) as { total?: number };
    totals.input += usage.input ?? 0;
    totals.output += usage.output ?? 0;
    totals.cacheRead += usage.cacheRead ?? 0;
    totals.cacheWrite += usage.cacheWrite ?? 0;
    totals.reasoning += usage.reasoning ?? 0;
    totals.cost += cost.total ?? 0;
    totals.messages++;
  }
  return totals;
}

describe('Pi', () => {
  it('starts a new session with the flags that keep the workspace out of the run', () => {
    const plan = buildLaunch(
      specOf('pi'),
      input({ sessionId: 'pi-session-1', model: 'anthropic/claude-sonnet-5', effort: 'high' })
    );
    expect(plan.stdin).toBe(true);
    expect(plan.argv.slice(1)).toEqual([
      '--mode',
      'json',
      '--no-approve',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
      '--tools',
      'read,bash,edit,write',
      '--session-id',
      'pi-session-1',
      '--model',
      'anthropic/claude-sonnet-5',
      '--thinking',
      'high',
    ]);
    expect(plan.display).toEqual(plan.argv);
  });

  it('continues a session with --session', () => {
    const plan = buildLaunch(specOf('pi'), input({ resume: true, sessionId: 'pi-session-1' }));
    expect(plan.stdin).toBe(true);
    expect(plan.argv.slice(1)).toContain('--session');
    expect(plan.argv.slice(1)).not.toContain('--session-id');
    expect(plan.argv.slice(plan.argv.indexOf('--session'))).toEqual(['--session', 'pi-session-1']);
  });

  it('sends its tools into a container when the run is isolated, and nothing extra when off', () => {
    const container = buildLaunch(
      specOf('pi'),
      input({ isolation: { mode: 'container', extensionFile: '/state/pi-container.ts', sessionDir: '/state/sessions' } })
    );
    expect(container.argv.slice(1)).toEqual([
      '--mode',
      'json',
      '--no-approve',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
      '--tools',
      'read,bash,edit,write',
      '-e',
      '/state/pi-container.ts',
      '--session-dir',
      '/state/sessions',
      '--session-id',
      'sess-pi-0001',
    ]);
    // With isolation off, Sakuban still chooses the session folder, so a workspace's own Pi
    // settings cannot.
    const off = buildLaunch(specOf('pi'), input({ isolation: { mode: 'off', sessionDir: '/state/pi-sessions' } }));
    expect(off.argv.slice(1)).not.toContain('-e');
    const at = off.argv.indexOf('--session-dir');
    expect(off.argv.slice(at, at + 2)).toEqual(['--session-dir', '/state/pi-sessions']);
    // Without a folder from Sakuban the adapter invents none.
    const bare = buildLaunch(specOf('pi'), input({ isolation: { mode: 'off' } }));
    expect(bare.argv.slice(1)).not.toContain('--session-dir');
  });

  it('keeps the author’s extra arguments, and needs a session id', () => {
    const plan = buildLaunch(specOf('pi', { pi: { extraArgs: ['--verbose'] } }), input({ model: 'fake/ok' }));
    expect(plan.argv.slice(-3)).toEqual(['--model', 'fake/ok', '--verbose']);
    expect(() => buildLaunch(specOf('pi'), input({ sessionId: null }))).toThrow('Pi runs need a session id');
  });

  it('declares what it can do, and offers its own efforts', () => {
    const spec = specOf('pi');
    expect(spec.adapter.parser).toBe('pi-json');
    expect(spec.adapter.capabilities).toEqual({
      resumeSession: true,
      presetSessionId: true,
      reportsUsage: true,
      readBack: false,
      isolation: ['off', 'container'],
    });
    // Pi's tools go into a container by default; its own process stays on the machine.
    expect(spec.adapter.defaultIsolation).toBe('container');
    expect(spec.isolation).toBe('container');
    expect(specOf('pi', { pi: { isolation: 'off' } }).isolation).toBe('off');
    expect(spec.efforts).toEqual(PI_EFFORTS);
    expect(spec.efforts).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(spec.staticModels).toEqual([]);
    expect(spec.program).toBe('pi');
  });

  it('is a built-in agent: its config never becomes a second custom agent', () => {
    const specs = agentSpecs(makeWorkspace({ agents: { pi: { label: 'My Pi', command: ['other-pi'] } } }).ctx);
    const piSpecs = specs.filter((spec) => spec.id === 'pi');
    expect(piSpecs).toHaveLength(1);
    expect(piSpecs[0].label).toBe('My Pi');
    expect(piSpecs[0].program).toBe('pi');
    expect(specs.slice(0, 3).map((spec) => spec.id)).toEqual(['claude', 'pi', 'opencode']);
  });

  it('lets a custom agent print Pi’s output format without granting it Pi’s abilities', () => {
    const spec = specOf('mine', { mine: { label: 'Mine', command: ['mine'], parser: 'pi-json' } });
    expect(spec.adapter.parser).toBe('pi-json');
    expect(spec.adapter.capabilities).toEqual({
      resumeSession: false,
      presetSessionId: false,
      reportsUsage: false,
      readBack: false,
      isolation: ['off'],
    });
  });

  it('warns that a subscription signs in to paid extra usage, not the plan', async () => {
    const calls: string[][] = [];
    const runFor = (output: string | null) => async (args: string[]) => {
      calls.push(args);
      return output;
    };
    expect(await piAdapter.probeBillingNote!('/usr/bin/pi', runFor('{"status":"ready","provider":"anthropic","authType":"oauth"}\n'))).toBe(
      "Through Pi, a Claude subscription draws on paid extra usage rather than your plan (Pi's own warning). Claude Code uses the plan."
    );
    // Asking how a sign-in is billed must not refresh it.
    expect(calls[0]).toEqual(['auth', 'check', '--provider', 'anthropic', '--json', '--no-refresh']);
    for (const output of [
      '{"status":"ready","provider":"anthropic","authType":"api_key"}',
      '{"status":"not_ready","provider":"anthropic","reason":"credentials_not_configured"}',
      '{"status":"invalid","provider":"anthropic","reason":"invalid_state"}',
      'not json',
      null,
    ]) {
      expect(await piAdapter.probeBillingNote!('/usr/bin/pi', runFor(output))).toBeNull();
    }
  });

  it('reads its version and models from the program itself', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sakuban-pi-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'pi');
    writeFileSync(
      script,
      [
        '#!/bin/sh',
        'case "$1" in',
        '  --version) echo "1.5.2" ;;',
        `  --list-models) cat "${join(FIXTURES, 'pi-models.txt')}" ;;`,
        'esac',
        '',
      ].join('\n')
    );
    chmodSync(script, 0o755);
    const calls: string[][] = [];
    const run = (args: string[], timeoutMs: number) => {
      calls.push(args);
      return new Promise<string | null>((resolve) => {
        execFile(script, args, { timeout: timeoutMs }, (error, stdout) => resolve(error ? null : stdout));
      });
    };
    expect(await piAdapter.probeVersion!(script, run)).toBe('1.5.2');
    expect(await piAdapter.listModels!(script, run)).toEqual([
      'anthropic/claude-sonnet-5',
      'deepseek/deepseek-flash',
      'fake/fake-model',
    ]);
    // A listing runs Pi without letting the folder supply anything, and is not mistaken for a row.
    expect(calls).toContainEqual([
      '--list-models',
      '--no-approve',
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-context-files',
      '--no-mcp',
    ]);
  });
});

describe('Pi JSON parser', () => {
  const output = fixture('pi-stream.jsonl');

  it('turns a real stream into events', () => {
    const { events } = parseAll('pi-json', output);
    const tools = events.filter((event) => event.kind === 'tool');
    expect(tools.map((event) => event.tool)).toEqual(['bash', 'write', 'read', 'edit', 'read', 'bash']);
    expect(tools[0].text).toMatch(/^bash: echo "hostname=/);
    expect(tools[0].detail).toContain('"command"');
    expect(tools[1].text).toBe('write: src/routed.js');
    const results = events.filter((event) => event.kind === 'tool-result');
    expect(results).toHaveLength(6);
    expect(results.filter((event) => event.isError)).toHaveLength(2);
    expect(events.filter((event) => event.kind === 'text').at(-1)!.text).toBe('DONE: the scripted steps ran.');
  });

  it('counts each assistant message once, and reads the session and model from the stream', () => {
    const { parser } = parseAll('pi-json', output);
    const totals = reportedTotals(output);
    expect(totals.messages).toBe(7);
    const usage = parser.usage();
    expect(usage).toMatchObject({
      inputTokens: totals.input,
      outputTokens: totals.output,
      cacheReadTokens: totals.cacheRead,
      cacheWriteTokens: totals.cacheWrite,
      reasoningTokens: totals.reasoning,
      turns: totals.messages,
      complete: true,
      // The fixture's costs are catalog arithmetic, not a provider bill.
      costIsEstimate: true,
    });
    expect(usage.costUsd).toBeCloseTo(totals.cost, 12);
    expect(Object.keys(usage.byModel)).toEqual(['fake/fake-model']);
    expect(usage.byModel['fake/fake-model'].inputTokens).toBe(totals.input);
    expect(parser.sessionId).toBe('01a1f1de-ab82-708e-988f-45c3d026c47b');
    expect(parser.sessionSaved).toBe(true);
    expect(parser.resolvedModel).toBe('fake/fake-model');
    expect(parser.summary).toBe('DONE: the scripted steps ran.');
    expect(parser.terminal).toEqual({ ok: true, message: null });
    expect(parser.failure).toBeNull();
    expect(parser.expectsTerminal).toBe(true);
  });

  it('does not count the session header as a saved session', () => {
    const { parser } = parseAll('pi-json', fixture('pi-no-session.jsonl'));
    expect(parser.sessionId).toBe('01a1f1de-0000-7000-8000-000000000006');
    // Pi printed where the session would be, then ended before recording anything in it.
    expect(parser.sessionSaved).toBe(false);
    expect(parser.terminal).toBeNull();
  });

  it('does not count the cumulative message_update usage or the message turn_end repeats', () => {
    const { parser } = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'session', id: 's' }),
        JSON.stringify({ type: 'message_update', usage: { input: 100, output: 10, cost: { total: 1 } } }),
        JSON.stringify({ type: 'message_end', message: { role: 'assistant', provider: 'p', model: 'm', stopReason: 'stop', content: [{ type: 'text', text: 'hi' }], usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: { total: 0.5 } } } }),
        JSON.stringify({ type: 'turn_end', message: { role: 'assistant', usage: { input: 100, output: 10, cost: { total: 0.5 } } } }),
      ].join('\n')
    );
    expect(parser.usage()).toMatchObject({ inputTokens: 100, outputTokens: 10, costUsd: 0.5, turns: 1 });
  });

  it('reads a provider error as the run ending, not as the model’s failure', () => {
    const { parser, events } = parseAll('pi-json', fixture('pi-provider-error.jsonl'));
    // Two attempts, each its own assistant message: both count, and only the last ending stands.
    expect(parser.usage()).toMatchObject({ inputTokens: 24, turns: 2, complete: true });
    expect(parser.terminal).toEqual({ ok: false, message: 'OpenAI API error (529): overloaded' });
    expect(parser.failure).toEqual({
      kind: 'provider-error',
      message: 'The model provider failed: OpenAI API error (529): overloaded',
      resetsAt: null,
    });
    expect(events).toContainEqual({ kind: 'status', text: 'The model provider answered OpenAI API error (529): overloaded; retrying, attempt 1 of 3' });
    expect(events.at(-1)).toMatchObject({ kind: 'error', isError: true });
  });

  it('reads an abort as an ending with Pi’s own words', () => {
    const { parser } = parseAll('pi-json', fixture('pi-aborted.jsonl'));
    expect(parser.terminal).toEqual({ ok: false, message: 'The operation was aborted' });
    expect(parser.summary).toBe('Working on it.');
    expect(parser.failure).toBeNull();
    expect(parser.usage().complete).toBe(true);
  });

  it('reads output cut off at the model’s limit as an ending', () => {
    const { parser } = parseAll('pi-json', fixture('pi-length.jsonl'));
    expect(parser.terminal).toEqual({
      ok: false,
      message: 'Response was truncated: the model reached its output token limit.',
    });
    expect(parser.summary).toBe('The answer was cut off here.');
    expect(parser.failure).toBeNull();
  });

  it('has no ending when the stream stops before agent_settled', () => {
    const { parser, events } = parseAll('pi-json', fixture('pi-truncated.jsonl'));
    expect(parser.terminal).toBeNull();
    expect(parser.usage().complete).toBe(false);
    expect(parser.usage().inputTokens).toBe(90);
    expect(parser.summary).toBeNull();
    expect(events.filter((event) => event.kind === 'tool-result')).toHaveLength(1);
  });

  it('names a usage limit Pi reports, and a sign-in Pi reports', () => {
    const limit = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'session', id: 's' }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            provider: 'openai-codex',
            model: 'gpt-test',
            content: [],
            stopReason: 'error',
            errorMessage: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.',
            usage: { input: 1, output: 0 },
          },
        }),
        JSON.stringify({ type: 'agent_settled', aborted: false }),
      ].join('\n')
    ).parser;
    expect(limit.failure).toEqual({
      kind: 'usage-limit',
      message: 'The usage limit was reached: You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.',
      // Pi gives a relative wait, not a reset time, so nothing a date can hold is invented.
      resetsAt: null,
    });

    const signedOut = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'session', id: 's' }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: 'No API key found for anthropic.\n\nUse /login to log into a provider via OAuth or API key.',
          },
        }),
        JSON.stringify({ type: 'agent_settled', aborted: false }),
      ].join('\n')
    ).parser;
    expect(signedOut.failure).toEqual({
      kind: 'sign-in',
      message: 'Pi is not signed in to its model provider, or its sign-in was refused: No API key found for anthropic.',
      resetsAt: null,
    });
  });

  it('reads a provider refusing the credential as a sign-in problem, and a transient 429 as the provider failing', () => {
    const reply = (errorMessage: string) =>
      parseAll(
        'pi-json',
        [
          JSON.stringify({ type: 'session', id: 's' }),
          JSON.stringify({ type: 'message_end', message: { role: 'assistant', provider: 'deepseek', model: 'deepseek-flash', content: [], stopReason: 'error', errorMessage } }),
          JSON.stringify({ type: 'agent_settled', aborted: false }),
        ].join('\n')
      ).parser;

    expect(
      reply('401: {"message":"Authentication Fails, Your api key: ****view is invalid","type":"authentication_error"}').failure
    ).toMatchObject({ kind: 'sign-in' });
    // A throttle is not the account's plan running out.
    expect(reply('429: Too Many Requests').failure).toMatchObject({ kind: 'provider-error' });
    // A provider that could not be reached is not the model's failure either.
    expect(reply('Connection error.: fetch failed: connect ECONNREFUSED 127.0.0.1:443').failure).toMatchObject({
      kind: 'provider-error',
    });
  });

  it('reads Claude’s plan-limit wording passed through by Pi as a usage limit', () => {
    const parser = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'session', id: 's' }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            provider: 'anthropic',
            model: 'claude-sonnet-5',
            content: [],
            stopReason: 'error',
            errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"You\'ve hit your 5-hour limit · resets 3pm"}}',
          },
        }),
        JSON.stringify({ type: 'agent_settled', aborted: false }),
      ].join('\n')
    ).parser;
    expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: null });
  });

  it('records the model the provider actually served', () => {
    const { parser } = parseAll(
      'pi-json',
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          provider: 'anthropic',
          model: 'claude-haiku-4-5',
          responseModel: 'claude-haiku-4-5-20251001',
          content: [{ type: 'text', text: 'hi' }],
          stopReason: 'stop',
        },
      })
    );
    expect(parser.resolvedModel).toBe('anthropic/claude-haiku-4-5-20251001');
  });

  it('never puts a model name on an object prototype', () => {
    const { parser } = parseAll(
      'pi-json',
      JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', model: '__proto__', content: [], stopReason: 'stop', usage: { input: 5, output: 1 } },
      })
    );
    expect(parser.usage().inputTokens).toBe(5);
    expect(Object.prototype).not.toHaveProperty('inputTokens');
    expect(Object.prototype).not.toHaveProperty('outputTokens');
  });

  it('forgets an outside cause once the model answers again', () => {
    const { parser } = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Monthly usage limit reached' } }),
        JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Carrying on.' }], stopReason: 'stop' } }),
      ].join('\n')
    );
    expect(parser.failure).toBeNull();
  });

  it('tolerates unknown records and malformed lines', () => {
    const { parser, events } = parseAll(
      'pi-json',
      [
        JSON.stringify({ type: 'session', id: 's' }),
        JSON.stringify({ type: 'something_new', text: 'ignored' }),
        'not json at all',
        '{"broken":',
        JSON.stringify({ type: 'agent_end', messages: [], willRetry: false }),
      ].join('\n')
    );
    expect(events.map((event) => event.text)).toEqual(['not json at all', '{"broken":']);
    expect(parser.terminal).toBeNull();
    expect(parser.usage().inputTokens).toBeNull();
  });
});

describe('fake pi', () => {
  function runFakePi(args: string[], stdin: string, allowFailure = false) {
    const dir = mkdtempSync(join(tmpdir(), 'sakuban-fake-pi-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const options = {
      cwd: dir,
      input: stdin,
      encoding: 'utf8' as const,
      // The failing behaviours write to stderr; the test reads only the JSON stream.
      stdio: ['pipe', 'pipe', 'ignore'] as ('pipe' | 'ignore')[],
      env: { ...process.env, FAKE_AGENT_LOG: dir },
    };
    try {
      return { dir, output: execFileSync(process.execPath, [join(FIXTURES, 'fake-pi.mjs'), ...args], options) };
    } catch (error) {
      // A run that fails before its first message exits non-zero; its stream is still readable.
      if (!allowFailure) throw error;
      return { dir, output: String((error as { stdout?: unknown }).stdout ?? '') };
    }
  }

  it('speaks a stream that parses to a successful terminal', () => {
    const { output } = runFakePi(['--mode', 'json', '--session-id', 'sess-fake', '--model', 'fake/ok'], 'Build it.');
    const { parser } = parseAll('pi-json', output);
    expect(parser.terminal).toEqual({ ok: true, message: null });
    expect(parser.summary).toBe('Done.');
    expect(parser.sessionId).toBe('sess-fake');
    expect(parser.sessionSaved).toBe(true);
    expect(parser.resolvedModel).toBe('fake/fake-model');
    expect(parser.usage()).toMatchObject({ inputTokens: 12, outputTokens: 5, reasoningTokens: 1, turns: 1, complete: true });
  });

  it('has no saved session when it dies before its first message', () => {
    const { output } = runFakePi(['--mode', 'json', '--session-id', 'sess-fake', '--model', 'die'], 'Build it.', true);
    const { parser } = parseAll('pi-json', output);
    expect(parser.sessionId).toBe('sess-fake');
    expect(parser.sessionSaved).toBe(false);
    expect(parser.terminal).toBeNull();
  });

  it('exits 0 after a provider error, leaving the stop reason to end the run', () => {
    const { output } = runFakePi(['--mode', 'json', '--session-id', 'sess-fake', '--model', 'fail'], 'Build it.');
    const { parser } = parseAll('pi-json', output);
    expect(parser.terminal).toEqual({ ok: false, message: 'OpenAI API error (529): overloaded' });
    expect(parser.failure).toMatchObject({ kind: 'provider-error' });
  });
});
