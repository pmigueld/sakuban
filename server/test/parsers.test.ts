// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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
    // msg_0010 arrives twice (thinking, then text) with the same usage: counted once.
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

  it('leaves counts null when nothing was reported', () => {
    const parser = createClaudeParser();
    parser.feed('not json at all');
    const usage = parser.usage();
    expect(usage.inputTokens).toBeNull();
    expect(usage.outputTokens).toBeNull();
    expect(usage.complete).toBe(false);
  });
});

describe('opencode json parser', () => {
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
    // The final step's step_finish never arrived on standard output.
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
  });

  it('marks a turn that ended with stop as complete', () => {
    const parser = createOpencodeParser();
    parser.feed(JSON.stringify({ type: 'step_finish', part: { reason: 'stop', cost: 0.01, tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } } } }));
    expect(parser.usage()).toMatchObject({ inputTokens: 1, outputTokens: 2, reasoningTokens: 3, complete: true });
    expect(parser.terminal).toEqual({ ok: true, message: null });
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
});
