// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createClaudeParser,
  createOpencodeParser,
  createPiParser,
  createTextParser,
  type AgentParser,
} from '../../runs/parsers.ts';

const RESET = 1_790_000_000;
const RESET_ISO = new Date(RESET * 1000).toISOString();

const blockedLimit = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET } });
const allowedLimit = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } });
const warnedLimit = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'seven_day' } });

const text = fc.stringMatching(/^[A-Za-z0-9 .,!?-]{1,24}$/);

const claudeWork = (body: string) =>
  JSON.stringify({
    type: 'assistant',
    message: { id: `msg-${body}`, model: 'claude-test', content: [{ type: 'text', text: body }], usage: { input_tokens: 1, output_tokens: 1 } },
  });

const claudeSubagent = (body: string) =>
  JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: 'toolu_background',
    message: { id: `sub-${body}`, model: 'claude-haiku-5-5', content: [{ type: 'text', text: body }], usage: { input_tokens: 1, output_tokens: 1 } },
  });

const claudeSynthetic = JSON.stringify({ type: 'assistant', error: 'max_output_tokens', message: { model: '<synthetic>', content: [] } });
const claudeUser = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } });
const claudeUnrelatedResult = JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 20 });

type ClaudeStep = { line: string; expected: 'usage-limit' | null | 'same' };

const claudeStep = (): fc.Arbitrary<ClaudeStep> =>
  fc.oneof(
    fc.constant<ClaudeStep>({ line: blockedLimit, expected: 'usage-limit' }),
    fc.constant<ClaudeStep>({ line: allowedLimit, expected: null }),
    fc.constant<ClaudeStep>({ line: warnedLimit, expected: null }),
    fc.constant<ClaudeStep>({ line: claudeSynthetic, expected: 'same' }),
    fc.constant<ClaudeStep>({ line: claudeUser, expected: 'same' }),
    fc.constant<ClaudeStep>({ line: claudeUnrelatedResult, expected: 'same' }),
    text.map((got): ClaudeStep => ({ line: claudeWork(got), expected: null })),
    text.map((got): ClaudeStep => ({ line: claudeSubagent(got), expected: 'same' }))
  );

describe('drop an outside cause once the agent works past it (227e433)', () => {
  it('names a limit only while nothing has worked past it, whatever interleaving of limits and work follows', () => {
    fc.assert(
      fc.property(fc.array(claudeStep(), { minLength: 1, maxLength: 12 }), (steps) => {
        const parser = createClaudeParser();
        let expected: 'usage-limit' | null = null;
        steps.forEach((step, at) => {
          if (step.expected !== 'same') expected = step.expected;
          parser.feed(step.line);
          expect(parser.failure?.kind ?? null, `after step ${at}`).toBe(expected);
          if (step.expected === 'usage-limit') expect(parser.failure?.resetsAt).toBe(RESET_ISO);
        });
      }),
      { numRuns: 40 }
    );
  });

  it('lets a result name a new limit without the old limit’s reset, once the agent worked past the old one', () => {
    const clearing = fc.oneof(
      fc.constant(allowedLimit),
      fc.constant(warnedLimit),
      text.map((body) => claudeWork(body))
    );
    fc.assert(
      fc.property(fc.array(clearing, { minLength: 1, maxLength: 6 }), (clears) => {
        const parser = createClaudeParser();
        parser.feed(blockedLimit);
        expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: RESET_ISO });
        for (const line of clears) parser.feed(line);
        parser.feed(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, api_error_status: 429 }));
        expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: null });
      }),
      { numRuns: 20 }
    );
  });

  it('drops an opencode error once a step after it finishes, whatever the steps in between', () => {
    const error = (status: number) =>
      JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: `the provider said ${status}`, statusCode: status } } });
    const step = fc.oneof(
      fc.constant({ line: error(503), expected: 'provider-error' as const }),
      fc.constant({ line: error(429), expected: 'usage-limit' as const }),
      fc.constant({ line: JSON.stringify({ type: 'step_start', sessionID: 'ses_x', part: { type: 'step-start' } }), expected: 'same' as const }),
      text.map((got) => ({ line: JSON.stringify({ type: 'text', sessionID: 'ses_x', part: { text: got } }), expected: 'same' as const })),
      fc.constant({ line: JSON.stringify({ type: 'step_finish', sessionID: 'ses_x', part: { reason: 'tool-calls', cost: 0, tokens: { input: 1, output: 1 } } }), expected: null })
    );
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 12 }), (steps) => {
        const parser = createOpencodeParser();
        let expected: 'provider-error' | 'usage-limit' | null | 'same' = null;
        for (const got of steps) {
          if (got.expected !== 'same') expected = got.expected;
          parser.feed(got.line);
          expect(parser.failure?.kind ?? null).toBe(expected);
        }
      }),
      { numRuns: 40 }
    );
  });
});

describe('keep a limit a subagent works past on hold (2e88a8d)', () => {
  it('does not let a subagent message clear a limit the main conversation hit, however many of them arrive', () => {
    fc.assert(
      fc.property(fc.array(text, { minLength: 1, maxLength: 5 }), fc.array(text, { minLength: 0, maxLength: 5 }), (first, later) => {
        const parser = createClaudeParser();
        parser.feed(blockedLimit);
        expect(parser.failure?.kind).toBe('usage-limit');
        for (const body of first) parser.feed(claudeSubagent(body));
        expect(parser.failure).toMatchObject({ kind: 'usage-limit', resetsAt: RESET_ISO });
        for (const body of later) parser.feed(claudeWork(body));
        if (later.length > 0) expect(parser.failure).toBeNull();
      }),
      { numRuns: 40 }
    );
  });
});

describe('never offer a Pi continuation whose session was not saved (1167cc0)', () => {
  const piEvent = fc.oneof(
    fc.constant({ line: JSON.stringify({ type: 'session', version: 3, id: 'session-1' }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'agent_start' }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'turn_start' }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'message_start', message: { role: 'user', content: [] } }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } }), saved: true }),
    text.map((body) => ({ line: JSON.stringify({ type: 'message_end', message: { role: 'assistant', model: 'fake/fake-model', content: [{ type: 'text', text: body }], stopReason: 'stop', usage: { input: 1, output: 1 } } }), saved: true })),
    fc.constant({ line: JSON.stringify({ type: 'message_end', message: { role: 'toolResult', content: [] } }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'tool_execution_start', toolName: 'bash', args: {} }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'agent_settled' }), saved: false })
  );

  it('counts a Pi session as saved only once a user or assistant message has been written to it', () => {
    fc.assert(
      fc.property(fc.array(piEvent, { minLength: 1, maxLength: 12 }), (events) => {
        const parser = createPiParser();
        let saved = false;
        for (const event of events) {
          saved = saved || event.saved;
          parser.feed(event.line);
          expect(parser.sessionSaved).toBe(saved);
        }
      }),
      { numRuns: 40 }
    );
  });

  const claudeEvent = fc.oneof(
    fc.constant({ line: JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm' }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }), saved: false }),
    fc.constant({ line: JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }), saved: true }),
    text.map((body) => ({ line: claudeWork(body), saved: true }))
  );

  it('counts a Claude Code session as saved only at a user or assistant stream event', () => {
    fc.assert(
      fc.property(fc.array(claudeEvent, { minLength: 1, maxLength: 12 }), (events) => {
        const parser = createClaudeParser();
        let saved = false;
        for (const event of events) {
          saved = saved || event.saved;
          parser.feed(event.line);
          expect(parser.sessionSaved).toBe(saved);
        }
      }),
      { numRuns: 40 }
    );
  });

  it('leaves the question open for formats that cannot tell, whatever line they are given', () => {
    const line = fc.oneof(
      fc.string(),
      text.map((body) => JSON.stringify({ type: 'session', id: body })),
      text.map((body) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: body }] } }))
    );
    fc.assert(
      fc.property(line, (got) => {
        const opencode = createOpencodeParser();
        opencode.feed(got);
        expect(opencode.sessionSaved).toBeNull();
        const plain = createTextParser();
        plain.feed(got);
        expect(plain.sessionSaved).toBeNull();
      }),
      { numRuns: 20 }
    );
  });
});
