import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { createClaudeParser, createOpencodeParser, createTextParser, parseAll } from '../runs/parsers.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('Claude Code stream-json parser', () => {
  const output = fixture('claude-stream.jsonl');

  it('turns the stream into events', () => {
    const { events } = parseAll('claude-stream-json', output);
    expect(events.map((e) => e.kind)).toEqual(['status', 'tool', 'tool-result', 'text']);
    expect(events[0].text).toContain('claude-haiku-5-5');
    expect(events[1]).toMatchObject({ tool: 'Bash' });
    expect(events[1].text).toMatch(/^Bash: printf hi > hi.txt/);
    expect(events[1].detail).toContain('"command"');
    expect(events[2].text).toBe('[master 554d79b] add hi');
    expect(events[3].text).toBe('DONE');
  });

  it('counts a message repeated across content blocks once while live', () => {
    const lines = output.split('\n').filter(Boolean);
    const parser = createClaudeParser();
    for (const line of lines.filter((l) => !l.includes('"type":"result"'))) parser.feed(line);
    const live = parser.usage();
    expect(live.inputTokens).toBe(2 + 2);
    expect(live.outputTokens).toBe(16 + 4);
    expect(live.cacheReadTokens).toBe(9074 + 21064);
    expect(live.cacheWriteTokens).toBe(11990 + 1987);
    expect(live.complete).toBe(false);
    expect(live.costUsd).toBeNull();
    expect(live.byModel['claude-haiku-5-5'].inputTokens).toBe(4);
  });

  it('replaces live counts with the result totals from modelUsage', () => {
    const { parser } = parseAll('claude-stream-json', output);
    const usage = parser.usage();
    expect(usage).toMatchObject({
      inputTokens: 1237,
      outputTokens: 294,
      cacheReadTokens: 30138,
      cacheWriteTokens: 13977,
      reasoningTokens: 149,
      turns: 2,
      complete: true,
      costIsEstimate: true,
    });
    expect(usage.costUsd).toBeCloseTo(0.00336748, 8);
    expect(Object.keys(usage.byModel)).toEqual(['claude-haiku-5-5']);
    expect(parser.summary).toBe('DONE');
    expect(parser.terminal).toEqual({ ok: true, message: null });
    expect(parser.sessionId).toBe('00000000-0000-4000-8000-000000000001');
    expect(parser.resolvedModel).toBe('claude-haiku-5-5');
  });

  it('sums every model in modelUsage, including subagents', () => {
    const parser = createClaudeParser();
    parser.feed(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm', apiKeySource: 'ANTHROPIC_API_KEY' }));
    parser.feed(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        num_turns: 5,
        total_cost_usd: 0.5,
        usage: { input_tokens: 1, output_tokens: 1 },
        modelUsage: {
          main: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40, costUSD: 0.4 },
          sub: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.1 },
        },
      })
    );
    const usage = parser.usage();
    expect(usage).toMatchObject({ inputTokens: 11, outputTokens: 22, cacheReadTokens: 33, cacheWriteTokens: 44, costUsd: 0.5 });
    expect(usage.costIsEstimate).toBe(false);
    expect(usage.reasoningTokens).toBeNull();
  });

  it('reports an error result as a failed terminal event', () => {
    const { parser, events } = parseAll(
      'claude-stream-json',
      [
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm' }),
        JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 9 }),
      ].join('\n')
    );
    expect(parser.terminal).toEqual({ ok: false, message: 'error_max_turns' });
    expect(parser.summary).toBeNull();
    expect(events.at(-1)).toMatchObject({ kind: 'error', isError: true });
  });

  it('counts the init event alone as no saved session, and a message as one', () => {
    const init = JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    expect(parseAll('claude-stream-json', init).parser.sessionSaved).toBe(false);
    const answered = JSON.stringify({
      type: 'assistant',
      message: { id: 'msg_1', model: 'm', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 1, output_tokens: 1 } },
    });
    expect(parseAll('claude-stream-json', [init, answered].join('\n')).parser.sessionSaved).toBe(true);
    expect(parseAll('claude-stream-json', output).parser.sessionSaved).toBe(true);
  });

  it('leaves counts null when nothing was reported', () => {
    const parser = createClaudeParser();
    parser.feed('not json at all');
    const usage = parser.usage();
    expect(usage.inputTokens).toBeNull();
    expect(usage.outputTokens).toBeNull();
    expect(usage.complete).toBe(false);
  });

  describe('failures outside the model’s work', () => {
    const reset = new Date(1790000000 * 1000).toISOString();

    it('reports a rejected rate limit as a usage limit with its reset', () => {
      const { parser, events } = parseAll('claude-stream-json', fixture('claude-usage-limit.jsonl'));
      expect(parser.failure).toEqual({
        kind: 'usage-limit',
        message: "Claude's usage limit was reached (five-hour window).",
        resetsAt: reset,
      });
      expect(parser.terminal).toEqual({ ok: false, message: "You've hit your 5-hour limit · resets 3pm" });
      expect(parser.resolvedModel).toBe('claude-haiku-5-5');
      const statuses = events.filter((e) => e.kind === 'status').map((e) => e.text);
      expect(statuses[0]).toContain('claude-haiku-5-5');
      expect(statuses).toContain(`Usage limit reached (five-hour window), resets ${reset}`);
    });

    it('lets a rejected limit served from overage pass', () => {
      const { parser, events } = parseAll('claude-stream-json', fixture('claude-overage-allowed.jsonl'));
      expect(parser.failure).toBeNull();
      expect(parser.terminal).toEqual({ ok: true, message: null });
      expect(events.some((e) => e.kind === 'status' && e.text.includes('Usage limit'))).toBe(false);
    });

    it('warns as the limit approaches without failing the run', () => {
      const { parser, events } = parseAll(
        'claude-stream-json',
        JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'seven_day', resetsAt: 1790000000 } })
      );
      expect(parser.failure).toBeNull();
      expect(events).toEqual([{ kind: 'status', text: 'Approaching the usage limit (seven-day window)' }]);
    });

    it('stops counting a limit once the agent works past it', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }),
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } }),
          JSON.stringify({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'Carrying on.' }] } }),
          JSON.stringify({ type: 'assistant', error: 'max_output_tokens', message: { model: '<synthetic>', content: [] } }),
          JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 20 }),
        ].join('\n')
      );
      expect(parser.terminal).toEqual({ ok: false, message: 'error_max_turns' });
      expect(parser.failure).toBeNull();
    });

    it('forgets an outside cause once the model answers again', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }),
          JSON.stringify({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'Carrying on.' }] } }),
        ].join('\n')
      );
      expect(parser.failure).toBeNull();
    });

    it('leaves no outside cause when the run is killed after the limit let it through', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }),
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } }),
          JSON.stringify({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'Carrying on.' }] } }),
        ].join('\n')
      );
      expect(parser.terminal).toBeNull();
      expect(parser.failure).toBeNull();
    });

    it('forgets a limit as soon as a warning replaces the rejection', () => {
      const parser = createClaudeParser();
      parser.feed(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }));
      parser.feed(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'seven_day' } }));
      expect(parser.failure).toBeNull();
    });

    it('keeps a limit only a synthetic message names, even when nothing follows', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }),
          JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [] }, error: 'rate_limit' }),
        ].join('\n')
      );
      expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: new Date(1790000000 * 1000).toISOString() });
    });

    it('lets the result name a limit the agent had worked past', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }),
          JSON.stringify({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'Carrying on.' }] } }),
          JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, api_error_status: 429 }),
        ].join('\n')
      );
      expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: null });
    });

    it('keeps the latest reset when several limits report one', () => {
      const parser = createClaudeParser();
      parser.feed(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 } }));
      parser.feed(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1790500000 } }));
      expect(parser.failure).toEqual({
        kind: 'usage-limit',
        message: "Claude's usage limit was reached (seven-day window).",
        resetsAt: new Date(1790500000 * 1000).toISOString(),
      });
    });

    it('ignores a reset time a date cannot hold', () => {
      for (const resetsAt of [0, -1790000000, 1e300, 'tomorrow']) {
        const { parser } = parseAll(
          'claude-stream-json',
          JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } })
        );
        expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: null });
      }
    });

    it('reports a refused sign-in', () => {
      const { parser } = parseAll('claude-stream-json', fixture('claude-signed-out.jsonl'));
      expect(parser.failure).toEqual({
        kind: 'sign-in',
        message: 'Claude Code is not signed in, or its sign-in was refused: Invalid API key · Please run /login',
        resetsAt: null,
      });
    });

    it('reports an overloaded API as a provider error, after saying it is retrying', () => {
      const { parser, events } = parseAll('claude-stream-json', fixture('claude-provider-error.jsonl'));
      expect(parser.failure).toMatchObject({ kind: 'provider-error', resetsAt: null });
      expect(parser.failure!.message).toMatch(/^The Claude API failed: API Error: 529/);
      expect(events.map((e) => e.text)).toContain('The API answered overloaded (529); retrying, attempt 1 of 10');
    });

    it('leaves a plain agent error to the model', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm' }),
          JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [] }, error: 'max_output_tokens' }),
          JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1 }),
        ].join('\n')
      );
      expect(parser.failure).toBeNull();
      expect(parser.terminal).toEqual({ ok: false, message: 'error_during_execution' });
    });

    it('keeps the failure an assistant error named when the result does not name one', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        [
          JSON.stringify({
            type: 'assistant',
            message: { model: '<synthetic>', content: [{ type: 'text', text: 'OAuth token has expired' }] },
            error: 'authentication_failed',
          }),
          JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true }),
        ].join('\n')
      );
      expect(parser.failure).toMatchObject({ kind: 'sign-in' });
      expect(parser.failure!.message).toContain('OAuth token has expired');
    });

    it('reads the error an assistant message names', () => {
      const cases: Array<[string, string | null]> = [
        ['rate_limit', 'usage-limit'],
        ['billing_error', 'usage-limit'],
        ['authentication_failed', 'sign-in'],
        ['oauth_org_not_allowed', 'sign-in'],
        ['account_on_hold', 'sign-in'],
        ['verification_required', 'sign-in'],
        ['cloud_credential_error', 'sign-in'],
        ['overloaded', 'provider-error'],
        ['server_error', 'provider-error'],
        ['max_output_tokens', null],
        ['invalid_request', null],
      ];
      for (const [error, kind] of cases) {
        const { parser } = parseAll(
          'claude-stream-json',
          JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [] }, error })
        );
        expect([error, parser.failure?.kind ?? null]).toEqual([error, kind]);
      }
    });

    it('reads Claude’s own limit wording in a result, with the reset it names', () => {
      const { parser } = parseAll(
        'claude-stream-json',
        JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          result: "You've hit your 5-hour limit · Resets at 2026-11-17T15:00:00.000Z.",
        })
      );
      expect(parser.failure).toEqual({
        kind: 'usage-limit',
        message: "Claude's usage limit was reached.",
        resetsAt: '2026-11-17T15:00:00.000Z',
      });
    });

    it('gives the same result for the same output', () => {
      const first = parseAll('claude-stream-json', fixture('claude-usage-limit.jsonl')).parser;
      const second = parseAll('claude-stream-json', fixture('claude-usage-limit.jsonl')).parser;
      expect(second.failure).toEqual(first.failure);
      expect(second.terminal).toEqual(first.terminal);
      expect(second.usage()).toEqual(first.usage());
      expect(second.summary).toBe(first.summary);
    });
  });
});

describe('opencode json parser', () => {
  it('leaves the saved-session question to the agent that reports its own ids', () => {
    expect(parseAll('opencode-json', fixture('opencode-probe.jsonl')).parser.sessionSaved).toBeNull();
  });

  it('sums step_finish tokens and keeps reasoning separate', () => {
    const { parser, events } = parseAll('opencode-json', fixture('opencode-probe.jsonl'));
    const usage = parser.usage();
    expect(usage).toMatchObject({
      inputTokens: 6559 + 178 + 150,
      outputTokens: 130 + 42 + 48,
      reasoningTokens: 0 + 31 + 98,
      cacheReadTokens: 1536 + 8064 + 8192,
      cacheWriteTokens: 0,
      costUsd: 0,
      turns: 3,
    });
    expect(usage.complete).toBe(false);
    expect(parser.terminal).toBeNull();
    expect(parser.sessionId).toBe('ses_fixture0001');
    expect(parser.summary).toBe('Created `note.txt` containing exactly `ok`.');
    expect(events.filter((e) => e.kind === 'tool').map((e) => e.tool)).toEqual(['write', 'shell', 'shell']);
    expect(events.filter((e) => e.kind === 'tool-result')).toHaveLength(3);
  });

  it('takes authoritative totals from the session export', () => {
    const parser = createOpencodeParser();
    for (const line of fixture('opencode-stream.jsonl').split('\n')) parser.feed(line);
    expect(parser.usage().inputTokens).toBe(7836);
    expect(parser.usage().complete).toBe(false);

    const exported = JSON.parse(fixture('opencode-export.json'));
    expect(parser.applyExport(exported, null)).toBe(true);
    const usage = parser.usage();
    expect(usage).toMatchObject({ inputTokens: 9287, outputTokens: 54, reasoningTokens: 91, cacheReadTokens: 22848, complete: true });
    expect(parser.resolvedModel).toBe('opencode/glm-5.3-flash-free');
    expect(parser.terminal).toEqual({ ok: true, message: null });
    expect(parser.summary).toBe('DONE');
  });

  it('counts only the continuation’s own messages when given a start time', () => {
    const parser = createOpencodeParser();
    const exported = JSON.parse(fixture('opencode-export.json'));
    expect(parser.applyExport(exported, 1794589999379)).toBe(true);
    expect(parser.usage()).toMatchObject({ inputTokens: 310 + 336, outputTokens: 19 + 4, cacheReadTokens: 7616 * 2, turns: 2 });
    expect(parser.summary).toBe('DONE2');
  });

  it('treats an error event as a failed end', () => {
    const { parser, events } = parseAll(
      'opencode-json',
      JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { name: 'ProviderError', data: { message: 'model not found' } } })
    );
    expect(parser.terminal).toEqual({ ok: false, message: 'model not found' });
    expect(events).toEqual([{ kind: 'error', text: 'model not found', isError: true }]);
    expect(parser.failure).toBeNull();
  });

  it('reports a 429 as a usage limit', () => {
    const { parser, events } = parseAll('opencode-json', fixture('opencode-usage-limit.jsonl'));
    expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: null });
    expect(parser.failure!.message).toMatch(/^The usage limit was reached: 429 /);
    expect(parser.terminal).toMatchObject({ ok: false });
    expect(events.at(-1)).toMatchObject({ kind: 'error', isError: true });
    expect(parser.summary).toBe("I'll run the tests.");
  });

  it('reports a refused provider sign-in', () => {
    const { parser } = parseAll('opencode-json', fixture('opencode-signed-out.jsonl'));
    expect(parser.failure).toEqual({
      kind: 'sign-in',
      message: 'opencode is not signed in, or its sign-in was refused: Please run `opencode auth login` to sign in to anthropic.',
      resetsAt: null,
    });
  });

  it('reports a server error as the provider failing', () => {
    const { parser } = parseAll(
      'opencode-json',
      JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: '503 Service Unavailable', statusCode: 503, isRetryable: true } } })
    );
    expect(parser.failure).toMatchObject({ kind: 'provider-error' });
  });

  it('reads Claude’s limit wording passed through opencode', () => {
    const { parser } = parseAll(
      'opencode-json',
      JSON.stringify({
        type: 'error',
        sessionID: 'ses_x',
        error: { name: 'ProviderResponseError', data: { message: "You've hit your 5-hour limit · Resets at 2026-11-17T15:00:00.000Z." } },
      })
    );
    expect(parser.failure).toEqual({
      kind: 'usage-limit',
      message: "The usage limit was reached: You've hit your 5-hour limit · Resets at 2026-11-17T15:00:00.000Z.",
      resetsAt: '2026-11-17T15:00:00.000Z',
    });
  });

  it('marks a turn that ended with stop as complete', () => {
    const parser = createOpencodeParser();
    parser.feed(JSON.stringify({ type: 'step_finish', part: { reason: 'stop', cost: 0.01, tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } } } }));
    expect(parser.usage()).toMatchObject({ inputTokens: 1, outputTokens: 2, reasoningTokens: 3, complete: true });
    expect(parser.terminal).toEqual({ ok: true, message: null });
  });

  it('drops an error once opencode completes a step after it', () => {
    const { parser } = parseAll(
      'opencode-json',
      [
        JSON.stringify({ type: 'step_start', sessionID: 'ses_x', part: { type: 'step-start' } }),
        JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: '503 Service Unavailable', statusCode: 503 } } }),
        JSON.stringify({ type: 'step_start', sessionID: 'ses_x', part: { type: 'step-start' } }),
        JSON.stringify({ type: 'step_finish', sessionID: 'ses_x', part: { reason: 'tool-calls', cost: 0, tokens: { input: 4, output: 2 } } }),
      ].join('\n')
    );
    expect(parser.failure).toBeNull();
    expect(parser.usage().inputTokens).toBe(4);
  });
});

describe('text parser', () => {
  it('emits lines and uses the last paragraph as the summary', () => {
    const parser = createTextParser();
    const events = ['\u001b[32mworking\u001b[0m', '', 'Built the thing.', 'Tests pass.', ''].flatMap((l) => parser.feed(l));
    expect(events.map((e) => e.text)).toEqual(['working', 'Built the thing.', 'Tests pass.']);
    expect(parser.summary).toBe('Built the thing.\nTests pass.');
    expect(parser.usage().inputTokens).toBeNull();
    expect(parser.usage().complete).toBe(false);
  });

  it('keeps a usage limit when only a subagent goes on working', () => {
    const lines = fixture('claude-usage-limit.jsonl').trim().split('\n');
    const subagent = JSON.stringify({
      type: 'assistant',
      message: { id: 'child', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Background task finished.' }], usage: { input_tokens: 1, output_tokens: 1 } },
      parent_tool_use_id: 'toolu_background',
    });
    const withResult = parseAll('claude-stream-json', [...lines.slice(0, -1), subagent, lines.at(-1)!].join('\n')).parser;
    expect(withResult.failure).toMatchObject({ kind: 'usage-limit', resetsAt: new Date(1790000000 * 1000).toISOString() });
    const olderResult = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true });
    expect(parseAll('claude-stream-json', [...lines.slice(0, -1), subagent, olderResult].join('\n')).parser.failure).toMatchObject({ kind: 'usage-limit' });
  });
});

describe('Codex json parser', () => {
  it('reads the thread, commands, answer and uncached input', () => {
    const { parser, events } = parseAll('codex-json', fixture('codex-stream.jsonl'));
    expect(parser.sessionId).toBe('01a28471-dbe7-7d42-abf0-ca1c588324e5');
    expect(parser.sessionSaved).toBe(true);
    expect(events.map((e) => e.kind)).toEqual(['text', 'tool', 'tool-result', 'tool', 'tool-result', 'tool', 'tool-result', 'text']);
    expect(events[3]).toMatchObject({ tool: 'shell', text: "shell: /bin/zsh -lc 'cat hello.txt'" });
    expect(events[4].text).toBe('hello');
    expect(parser.summary).toBe('Created hello.txt containing hello and ran `cat hello.txt` and `ls` successfully.');
    expect(parser.resolvedModel).toBeNull();
    expect(parser.usage()).toMatchObject({
      inputTokens: 6242, outputTokens: 99, cacheReadTokens: 29324, cacheWriteTokens: 0, reasoningTokens: 0, complete: true, costUsd: null,
    });
    expect(parser.terminal).toEqual({ ok: true, message: null });
  });

  it('waits for a turn before treating a thread as saved and keeps reconnect notices non-terminal', () => {
    const { parser, events } = parseAll('codex-json', '{"type":"thread.started","thread_id":"id"}\n{"type":"error","message":"retry"}');
    expect(events).toEqual([{ kind: 'text', text: 'retry', isError: true }]);
    expect(parser.sessionSaved).toBe(false);
    expect(parser.terminal).toBeNull();
  });

  it('shows reasoning, edits, searches, tasks, MCP calls and errors', () => {
    const { parser } = parseAll('codex-json', '');
    const feed = (item: object, type = 'item.completed') => parser.feed(JSON.stringify({ type, item }));
    expect(feed({ type: 'reasoning', text: '  ' })).toEqual([]);
    expect(feed({ type: 'reasoning', text: 'plan' })).toEqual([{ kind: 'thinking', text: 'plan' }]);
    expect(feed({ type: 'file_change', changes: [{ kind: 'add', path: 'a' }, { kind: 'update', path: 'b' }] })[0])
      .toMatchObject({ kind: 'tool', tool: 'edit', detail: 'add a\nupdate b' });
    expect(feed({ type: 'web_search', query: 'docs' })[0]).toMatchObject({ tool: 'web_search', text: 'web_search: docs' });
    expect(feed({ type: 'todo_list', items: [{ text: 'read', completed: true }, { text: 'write', completed: false }] })[0])
      .toEqual({ kind: 'text', text: '[x] read\n[ ] write' });
    const call = { type: 'mcp_tool_call', server: 'docs', tool: 'lookup', arguments: { query: 'help' } };
    expect(feed(call, 'item.started')[0]).toMatchObject({ kind: 'tool', tool: 'docs.lookup' });
    expect(feed({ ...call, result: 'found' })[0]).toMatchObject({ kind: 'tool-result', text: 'found' });
    expect(feed({ ...call, error: 'missing' })[0]).toMatchObject({ kind: 'tool-result', text: 'missing', isError: true });
    expect(feed({ type: 'error', message: 'bad' })[0]).toEqual({ kind: 'text', text: 'bad', isError: true });
  });

  it('recognises the CLI usage limit until the model answers again', () => {
    const message = "You’ve hit your usage limit. Try later.";
    const { parser, events } = parseAll('codex-json', JSON.stringify({ type: 'turn.failed', error: { message } }));
    expect(events).toEqual([{ kind: 'error', text: message, isError: true }]);
    parser.feed('{"type":"item.completed","item":{"type":"reasoning","text":"wait"}}');
    expect(parser.terminal).toEqual({ ok: false, message });
    expect(parser.failure?.kind).toBe('usage-limit');
    parser.feed('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}');
    expect(parser.failure).toBeNull();
    expect(parser.terminal).toEqual({ ok: false, message });
    parser.feed('{"type":"turn.started"}');
    expect(parser.terminal).toBeNull();
  });

  it('leaves other failures unclassified', () => {
    const { parser } = parseAll('codex-json', '{"type":"turn.failed","error":{"message":"unauthorised"}}');
    expect(parser.terminal).toEqual({ ok: false, message: 'unauthorised' });
    expect(parser.failure).toBeNull();
  });
});
