import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ParserKind } from '../../../server/agents.ts';
import { createParser, type AgentParser, type OpencodeParser } from '../../../server/runs/parsers.ts';
import { packed, random } from './values.ts';

const root = resolve(import.meta.dirname, '../../..');
const fixtures = join(root, 'server/test/fixtures');
const TESTS = ['parsers', 'pi', 'agents'].map((name) => `server/test/${name}.test.ts`);
const KINDS: ParserKind[] = ['claude-stream-json', 'opencode-json', 'codex-json', 'pi-json', 'text'];

type Piece = [string, number];
type Input = { line: string } | { pieces: Piece[] } | { export: string; since: number | null };

interface Source {
  from: string;
  kind: ParserKind;
  inputs: Input[];
}

interface Step {
  events?: unknown;
  state?: Record<string, unknown>;
  read?: boolean;
}

const kindOf = (name: string): ParserKind => KINDS.find((kind) => name.startsWith(kind.split('-')[0])) ?? 'text';
const line = (value: unknown): Input => ({ line: typeof value === 'string' ? value : JSON.stringify(value) });

function recorded(): Source[] {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-golden-'));
  try {
    const log = join(dir, 'lines.jsonl');
    const ran = Bun.spawnSync([process.execPath, 'scripts/test.ts', '--preload', './scripts/golden/engine-agents/record.ts', ...TESTS], {
      cwd: root,
      env: { ...process.env, SAKUBAN_GOLDEN_RECORD: log },
      stdout: 'ignore',
      stderr: 'pipe',
    });
    if (ran.exitCode !== 0) throw new Error(ran.stderr.toString());
    const parsers = new Map<string, Source>();
    for (const row of readFileSync(log, 'utf8').trim().split('\n')) {
      const { id, kind, line: text } = JSON.parse(row) as { id: string; kind: ParserKind; line: string };
      if (!parsers.has(id)) parsers.set(id, { from: 'tests', kind, inputs: [] });
      parsers.get(id)!.inputs.push({ line: text });
    }
    return [...parsers.values()];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function samples(): Source[] {
  const files = readdirSync(fixtures).filter((name) => name.endsWith('.jsonl') || name.endsWith('.txt'));
  const own = files.map((name): Source => ({ from: name, kind: kindOf(name), inputs: readFileSync(join(fixtures, name), 'utf8').split('\n').map(line) }));
  const crossed = files.flatMap((name) =>
    KINDS.filter((kind) => kind !== kindOf(name)).map((kind): Source => ({
      from: `${name} read as ${kind}`,
      kind,
      inputs: readFileSync(join(fixtures, name), 'utf8').split('\n').slice(0, 12).map(line),
    }))
  );
  return [...own, ...crossed];
}

const AWKWARD: unknown[] = [
  null, true, false, 0, -0, 1, -3, 1.5, 429, 401, 503, 1e21, 1e-7, 1790000000, '', ' ', '\ufeff', '\u0085', 'x', '0', 'allowed', 'rejected', 'error',
  "You've hit your 5-hour limit", 'a\nb', '\n\n  second line', '🙂', [], {}, [null], ['x', null], [[]], [1, [2, null], { a: 1 }], { type: 'text' }, { type: 'text', text: 5 },
  { b: 1, 2: 'two', 1: 'one' }, { command: '' }, { command: 'ls\nrm', path: 'p' }, { type: 'image' }, { toolName: 'x' },
];

function paths(value: unknown, at: Array<string | number> = []): Array<Array<string | number>> {
  if (!value || typeof value !== 'object') return [at];
  const inner = Object.entries(value).flatMap(([key, child]) => paths(child, [...at, Array.isArray(value) ? Number(key) : key]));
  return at.length ? [at, ...inner] : inner;
}

function changed(text: string, next: () => number): string {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const roll = next();
  if (roll < 0.12) return text.slice(0, Math.floor(next() * text.length)).toWellFormed();
  if (roll < 0.2) {
    const at = Math.floor(next() * text.length);
    return (text.slice(0, at) + pick(['"', '\\', '{', '}', ',', '\u0000', '\t', '\\u12', '\\ud83d\\ude00', '1', ' ', ':']) + text.slice(at + (next() < 0.5 ? 1 : 0))).toWellFormed();
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  const where = paths(value);
  if (where.length === 0) return text;
  for (let i = 0; i < 1 + Math.floor(next() * 2); i++) {
    const path = pick(where);
    let holder = value as Record<string | number, unknown>;
    for (const key of path.slice(0, -1)) {
      if (!holder || typeof holder !== 'object') break;
      holder = holder[key] as Record<string | number, unknown>;
    }
    if (!holder || typeof holder !== 'object') continue;
    const key = path.at(-1)!;
    if (next() < 0.2 && !Array.isArray(holder)) delete holder[key];
    else holder[key] = structuredClone(pick(AWKWARD));
  }
  return JSON.stringify(value);
}

function broken(kind: ParserKind, known: string[], count: number, seed: number): Source[] {
  const next = random(seed);
  const pick = () => known[Math.floor(next() * known.length)];
  return Array.from({ length: count }, (_, at): Source => {
    const length = 1 + Math.floor(next() * 7);
    return { from: `seed ${seed}, ${at}`, kind, inputs: Array.from({ length }, () => line(next() < 0.75 ? changed(pick(), next) : pick())) };
  });
}

const rate = (info: object) => line({ type: 'rate_limit_event', rate_limit_info: info });
const answer = (extra: object = {}, message: object = {}) => line({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'ok' }], ...message }, ...extra });
const result = (extra: object) => line({ type: 'result', subtype: 'error_during_execution', is_error: true, ...extra });

const TIMES = [
  '2026-11-17T15:00:00.000Z', '2026-11-17T15:00Z', '2026-11-17T15Z', '2026-11-17T24:00:00Z', '2026-11-17T24:00:00.5Z', '2026-02-30T10:00:00Z', '2026-02-32T10:00:00Z',
  '1970-01-01T00:00:00Z', '1969-12-31T00:00:00Z', '9999-12-31T23:59:59.999999Z', '2026-11-17T10:10:10.5799999999Z', '2026-13-17T10:00:00Z', '2026-11-17T::Z', '2026-11-17T15:00:00.Z',
];

const LIMIT_TEXTS = [
  ...TIMES.flatMap((time) => [`You've hit your 5-hour limit · Resets at ${time}.`, `You’ve hit your limit. Resets at ${time}`]),
  "You've hit your 5-hour limit · Resets at 2026-11-17T15:00:00Z.. ", "You've hit your limit xResets at 2026-11-17T15:00:00Z", "You've hit your limit Resets at 2026-11-17T15:00:00Z .",
  "You've hit your limits", "You've hit your unlimited", "You've hit your plan · limit", "You've hit your\nlimit", "  You've hit your limit_x limit", "you've hit your limit", "You've hit your limité",
  "Note: You've hit your limit", "You've hit your limit",
];

const PI_TEXTS = [
  'usage_limit_reached', 'x USAGE_NOT_INCLUDED x', 'rate_limit_exceeded', 'You have hit your ChatGPT usage limit', "You've reached your ChatGPT workspace's usage limit",
  'Monthly usage limit reached', 'subscription_sharing_usage_limit_exceeded', 'SUBSCRIPTION_SHARING_USAGE_LIMIT_EXCEEDED', 'subscription_sharing_workplace_individual_usage_limit_exceeded',
  'GoUsageLimitError', 'freeusagelimiterror', 'insufficient_quota', 'out of budget', 'Quota Exceeded', 'available balance', 'Billing', '{"code":1308}', '{"code" : "1308"}', '{"code":13081}',
  '{"code":"1308x"}', '{"Code":1308}', '429: {"code":\n1308}', "You've Hit Your 5-hour LIMIT", "You’ve hit your limit", "you've hit your · limit", "you've hit your x you've hit your limits limit",
  'No API key found for x', 'no api key for x', 'No API key', 'Authentication failed for "x"', "Authentication failed for 'x'", "Run '/login x' to re-authenticate", "run '/login\n' to re-authenticate",
  "run '/login ' to re-authenticate", "run '/login \n' to re-authenticate", '401', '401: x', '401x', '401_', '4011', '403 Forbidden', ' 401', '401é', 'authentication_error', 'invalid_api_key', 'Invalid x-api-key',
  'Unauthorized', 'OpenAI API error (529): x', 'openai api error (52): x', 'xAPI error (529): x', 'API error (529)', 'API error (5299): x', 'éAPI error (500):', '429: x', '429:x', '429 x', '429{', '429  \n{', '500: x', '5x0: x',
  '599 {', '600 {', '429:\u00a0x', '429:\u0085x', 'Provider stopped with: x', 'x provider stopped with: x', 'provider finish_reason: x', 'fetch failed', 'Connection Error', 'connection refused', 'connection lost', 'socket hang up',
  'network error', 'getaddrinfo', 'enotfound', 'EAI_AGAIN', 'other side closed', 'reset before headers', 'upstream connect', 'upstreamconnect', 'upstream  connect', 'upstream\nconnect', 'upstream🙂connect', 'upstreaméconnect',
  'stream ended without', 'stream disconnected before completion', 'stream was interrupted', 'http/2 stream failed', 'HTTP2 stream failed', 'http//2 stream failed', 'time out', 'timed out', 'timeout', 'timedout', 'timeed out',
  'subscription_sharing_usage_unavailable', 'subscription_sharing_user_unavailable', 'Subscription_sharing_user_unavailable', 'something else', ' ', '', 'ſubscription billıng', 'K timeout',
];

const wide = (units: number): Piece[] => [['a', units]];

function written(): Source[] {
  const cases: Source[] = [];
  const add = (from: string, kind: ParserKind, ...inputs: Input[]) => cases.push({ from, kind, inputs });
  for (const type of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_overage_included', 'overage', 'other', null, 5]) {
    add('windows', 'claude-stream-json', rate({ status: 'rejected', rateLimitType: type, resetsAt: 1790000000.9999 }), rate({ status: 'rejected', resetsAt: 1780000000 }), rate({ status: 'allowed_warning', rateLimitType: type }));
  }
  for (const overage of [{ overageStatus: 'allowed' }, { overageStatus: 'allowed_warning' }, { overageStatus: 'rejected' }, { isUsingOverage: true }, { overageInUse: true }, { isUsingOverage: 'true' }]) {
    add('overage', 'claude-stream-json', rate({ status: 'rejected', ...overage }), answer({ error: 'rate_limit', api_error_params: { rate_limit_info: { status: 'rejected', resetsAt: 1790000000, ...overage } } }, { model: '<synthetic>' }));
  }
  for (const status of ['odd', null, 5, true, ['a', null, [1]], { a: 1 }]) add('limit status', 'claude-stream-json', rate({ status }), line({ type: 'rate_limit_event' }), rate({}));
  for (const text of LIMIT_TEXTS) {
    add('limit wording', 'claude-stream-json', result({ result: text }));
    add('limit wording', 'claude-stream-json', rate({ status: 'rejected', rateLimitType: 'overage', resetsAt: 1790000000 }), result({ errors: [text, '', 5, 'second'], api_error_status: 429 }));
    add('limit wording', 'opencode-json', line({ type: 'error', error: { name: 'Odd', data: { message: text } } }));
    add('limit wording', 'codex-json', line({ type: 'turn.failed', error: { message: text } }));
  }
  for (const status of [400, 401, 403, 429, 499, 500, 503, 599, 600, '429', null]) {
    for (const reason of [undefined, 'blocking_limit']) {
      add('statuses', 'claude-stream-json', result({ api_error_status: status, terminal_reason: reason, result: "You've hit your limit" }), result({ api_error_status: status, result: 'words' }));
    }
    for (const name of ['APIError', 'ProviderAuthError', 'Other', undefined]) {
      add('statuses', 'opencode-json', line({ type: 'error', error: { name, data: { statusCode: status, message: 'said\nmore' } } }), line({ type: 'error', part: { error: { name, message: '' } } }));
    }
  }
  for (const text of PI_TEXTS) {
    const failed = { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: text, content: [] } };
    add('pi wording', 'pi-json', line(failed), line({ type: 'agent_settled' }));
    add('pi wording', 'pi-json', line({ type: 'auto_retry_end', success: false, finalError: text }), line({ type: 'auto_retry_end', success: true, finalError: 'billing' }));
  }
  for (const stopReason of ['stop', 'toolUse', 'deferred', 'error', 'aborted', 'length', 'odd', null, undefined]) {
    for (const errorMessage of ['said so', ' ', undefined]) {
      for (const aborted of [true, false]) {
        add('pi endings', 'pi-json', line({ type: 'message_end', message: { role: 'assistant', stopReason, errorMessage, provider: '', model: 'm', content: [] } }), line({ type: 'agent_settled', aborted }));
      }
    }
  }
  for (const names of [{ provider: 'p', model: 'm', responseModel: '' }, { model: 'm' }, { provider: 'p' }, { responseModel: 'r', provider: 5 }, { provider: '', model: '5' }]) {
    const usage = { input: 1.5, output: 2, cost: { total: 0.1, totalFromProvider: true } };
    add('pi models', 'pi-json', line({ type: 'message_end', message: { role: 'assistant', ...names, usage } }), line({ type: 'message_end', message: { role: 'assistant', model: 'z', usage: { cost: { total: 0.2 } } } }));
  }
  for (const key of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'other']) {
    const input = { prompt: 'last', nested: { list: [1, 'two', null, { deep: [] }], none: {} }, 7: 1e-7, [key]: `  \n${key} said\u2028\u0001"quoted"` };
    add('tool inputs', 'claude-stream-json', line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'T', input }, { type: 'tool_use', input: [input] }, { type: 'tool_use' }] } }));
    add('tool inputs', 'pi-json', line({ type: 'tool_execution_start', toolName: 'T', args: input }), line({ type: 'tool_execution_end', result: { content: [input, { type: 'text' }, { type: 'image' }, 5, 'x'] } }));
    add('tool inputs', 'opencode-json', line({ type: 'tool_use', part: { tool: 'T', state: { input, status: 'error', output: input } } }));
    add('tool inputs', 'codex-json', line({ type: 'item.started', item: { type: 'mcp_tool_call', tool: 'x', arguments: input } }), line({ type: 'item.completed', item: { type: 'mcp_tool_call', result: input } }));
  }
  const at = (kind: ParserKind, head: string, tail: string, units: number, end: string) => add('long lines', kind, { pieces: [[head, 1], ...wide(units), [end, 1], [tail, 1]] });
  for (const end of ['', 'é', '🙂', '🙂🙂', '\\ud83d', '\\ud83d\\ude00b']) {
    for (const units of [99_998, 99_999, 100_000, 100_001]) {
      at('claude-stream-json', '{"type":"assistant","message":{"content":[{"type":"text","text":"', '"}]}}', units, end);
      at('codex-json', '{"type":"item.completed","item":{"type":"agent_message","text":"', '"}}', units, end);
      if (!end.startsWith('\\')) at('text', '', '', units, end);
    }
    for (const units of [298, 299, 300, 301, 3998, 3999, 4000, 4001]) {
      at('pi-json', '{"type":"tool_execution_end","result":"', '"}', units, end);
      at('opencode-json', '{"type":"tool_use","part":{"tool":"bash","state":{"input":{"command":"', '"}}}}', units, end.startsWith('\\ud83d') && end.length < 8 ? '' : end);
      if (!end.startsWith('\\')) at('text', '', '', units, end);
    }
  }
  add('text', 'text', ...['\u001b[1;32mok\u001b[0m', '\u001b[?25l', '\u001b[ q\r', 'half \u001b[12', '\u001b[\u001b[0mx', '\r', 'a\r', 'last\r\r', '\u0085'].map(line));
  add('text', 'text', ...Array.from({ length: 230 }, (_, i) => line(i === 10 || i === 229 ? '' : `line ${i}`)));
  add('text', 'text', ...Array.from({ length: 230 }, (_, i) => line(i === 100 ? ' \ufeff' : `  line ${i} `)));
  add('nesting', 'claude-stream-json', { pieces: [['{"type":"assistant","message":{"content":[{"type":"tool_use","input":', 1], ['[', 60], [']', 60], ['}]}}', 1]] });
  add('half pairs', 'claude-stream-json', { line: '{"type":"result","subtype":"success","result":"cut \\ud83d"}' }, { line: '{"type":"system","subtype":"init","model":"\\udc00m"}' });
  add('key order', 'pi-json', { line: '{"type":"tool_execution_start","toolName":"T","args":{"b":1,"10":2,"2":{"z":1,"0":2},"01":3,"4294967295":4,"-1":5}}' });
  add('repeated keys', 'claude-stream-json', { line: '{"type":"x","type":"result","result":"a","subtype":"success","result":"b"}' });
  return cases;
}

function exports(scale: number): Source[] {
  const exported = readFileSync(join(fixtures, 'opencode-export.json'), 'utf8');
  const next = random(77);
  const since = [null, 0, 1794589999379, 1e15];
  const before = (n: number) => readFileSync(join(fixtures, 'opencode-stream.jsonl'), 'utf8').split('\n').slice(0, n).map(line);
  const texts = [
    exported, 'not json', '5', 'null', '[]', '{}', '{"messages":[null]}', '{"info":{"tokens":{"input":3}}}', '{"info":{"tokens":true,"model":{"id":"m","providerID":7}}}',
    '{"messages":[{"type":"assistant","tokens":{"input":1,"output":2},"cost":0.1,"model":{"id":"5"}},{"type":"assistant","tokens":{"input":1},"cost":0.2,"model":{"id":"b","providerID":"a"}},{"type":"assistant","tokens":{"input":1},"cost":0.7,"content":[null]}]}',
    '{"messages":[{"type":"assistant","tokens":1,"content":[{"type":"text","text":" a "},{"type":"text","text":"b "}]},{"type":"idle","outcome":"failed"},{"type":"idle","outcome":5}]}',
    ...Array.from({ length: 60 * scale }, () => {
      let text = exported;
      for (let i = 0; i < 1 + Math.floor(next() * 3); i++) text = changed(text, next);
      return text;
    }),
  ];
  return texts.flatMap((text, at) =>
    (at < 11 ? since : [since[at % 3]]).map((ms): Source => ({ from: `export ${at}`, kind: 'opencode-json', inputs: [...before(at % 5), { export: text, since: ms }] }))
  );
}

function sequences(scale: number): Source[] {
  const next = random(2025);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const claude = () =>
    pick([
      rate({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1790000000 }),
      rate({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1790500000 }),
      rate({ status: 'allowed', rateLimitType: 'five_hour' }),
      rate({ status: 'allowed_warning', rateLimitType: 'seven_day' }),
      answer({ error: 'max_output_tokens' }, { model: '<synthetic>', content: [] }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
      result({ subtype: 'error_max_turns', num_turns: 20 }),
      answer({}, { id: `m${Math.floor(next() * 3)}`, usage: { input_tokens: Math.floor(next() * 9), output_tokens: Math.floor(next() * 9), cache_read_input_tokens: null } }),
      answer({ parent_tool_use_id: 't' }, { model: 'claude-haiku-5-5', usage: { input_tokens: 1, output_tokens: 1 } }),
      answer({ error: 'overloaded' }, { model: '<synthetic>' }),
      result({ api_error_status: 429 }),
      line({ type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.1, modelUsage: { a: { inputTokens: 1, costUSD: 0.1 }, 3: { inputTokens: 2, costUSD: 0.2 }, 1: { costUSD: 0.7, thinkingTokens: 3 } } }),
    ]);
  const opencode = () =>
    pick([
      line({ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: 'the provider said 503', statusCode: 503 } } }),
      line({ type: 'error', sessionID: 'ses_y', error: { name: 'APIError', data: { message: 'the provider said 429', statusCode: 429 } } }),
      line({ type: 'step_start', sessionID: 'ses_x', part: { type: 'step-start' } }),
      line({ type: 'text', sessionID: 'ses_x', part: { text: pick(['one', ' two\n', ' ']) } }),
      line({ type: 'step_finish', part: { reason: pick(['tool-calls', 'stop', 'length', 'end-turn', '', null]), cost: 0.1, tokens: { input: 1, output: 1, cache: { read: 2 } } } }),
    ]);
  const pi = () =>
    pick([
      line({ type: 'session', version: 3, id: `session-${Math.floor(next() * 3)}` }),
      line({ type: 'message_start', message: { role: 'user', content: [] } }),
      line({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } }),
      line({ type: 'message_end', message: { role: 'toolResult', content: [] } }),
      line({ type: 'message_end', message: { role: 'assistant', model: 'm', provider: 'p', content: [{ type: 'thinking', thinking: 't' }, { type: 'text', text: ' x ' }], stopReason: pick(['stop', 'error', 'aborted', 'length']), errorMessage: pick([undefined, 'billing', 'odd']), usage: { input: 1, output: 1, cost: { total: 0.1 } } } }),
      line({ type: 'compaction_end', result: pick([{}, null]), errorMessage: pick(['no room\nx', '', undefined]) }),
      line({ type: 'auto_retry_start', attempt: pick([1, 1.5, null]), maxAttempts: 3, errorMessage: pick(['', '\n why', undefined]) }),
      line({ type: 'agent_settled', aborted: pick([true, false]) }),
    ]);
  const codex = () =>
    pick([
      line({ type: 'thread.started', thread_id: pick(['a', 'b', 5]) }),
      line({ type: 'turn.started' }),
      line({ type: 'turn.completed', usage: pick([null, 'x', { input_tokens: 5, cached_input_tokens: pick([3, 9]), output_tokens: 2, reasoning_output_tokens: 1 }]) }),
      line({ type: 'turn.failed', error: pick([null, 'x', {}, { message: 5 }, { message: "You've hit your usage limit" }]) }),
      line({ type: 'item.completed', item: { type: 'agent_message', phase: pick(['final_answer', 'commentary']), text: pick(['one', 'two', ' ']) } }),
      line({ type: 'item.completed', item: { type: 'command_execution', exit_code: pick([0, 1, null]), aggregated_output: pick([null, '', 'out\n', 7]) } }),
      line({ type: 'item.started', item: { type: 'command_execution', command: pick(['ls', null, ['a']]) } }),
      line({ type: 'item.completed', item: { type: 'file_change', changes: [null, { kind: 'add' }, { path: 'a', kind: 'update' }] } }),
      line({ type: 'item.completed', item: { type: 'todo_list', items: [null, { text: 'a', completed: 1 }] } }),
      line({ type: 'item.completed', item: { type: 'web_search', query: pick(['q', undefined]) } }),
      line({ type: 'error', message: pick(['m', null, { a: 1 }, [1, null, 'x']]) }),
    ]);
  const makers: Array<[ParserKind, () => Input]> = [['claude-stream-json', claude], ['opencode-json', opencode], ['pi-json', pi], ['codex-json', codex]];
  return makers.flatMap(([kind, make]) =>
    Array.from({ length: 60 * scale }, (): Source => ({ from: 'sequence', kind, inputs: Array.from({ length: 1 + Math.floor(next() * 12) }, make) }))
  );
}

const state = (parser: AgentParser): Record<string, unknown> => ({
  sessionId: parser.sessionId,
  sessionSaved: parser.sessionSaved,
  resolvedModel: parser.resolvedModel,
  summary: parser.summary,
  terminal: parser.terminal,
  failure: parser.failure,
  ...Object.fromEntries(Object.entries(parser.usage()).map(([key, value]) => [`usage.${key}`, value])),
  'usage.models': Object.keys(parser.usage().byModel),
});

const textOf = (input: { line: string } | { pieces: Piece[] }): string => ('line' in input ? input.line : input.pieces.map(([text, times]) => text.repeat(times)).join(''));

export function snapshot(parser: AgentParser): unknown {
  return packed(state(parser));
}

function play(source: Source): { steps: Array<Step | 0>; threw: number | null } {
  const parser = createParser(source.kind);
  const steps: Array<Step | 0> = [];
  let known: Record<string, string> = {};
  for (const [at, input] of source.inputs.entries()) {
    const step: Step = {};
    try {
      if ('export' in input) {
        try {
          (parser as OpencodeParser).applyExport(JSON.parse(input.export), input.since);
          step.read = true;
        } catch {
          step.read = false;
        }
      } else {
        const events = parser.feed(textOf(input));
        if (events.length) step.events = packed(events);
      }
    } catch {
      return { steps, threw: at };
    }
    const now = Object.fromEntries(Object.entries(state(parser)).map(([key, value]) => [key, JSON.stringify(packed(value))]));
    const moved = Object.keys(now).filter((key) => now[key] !== known[key]);
    if (moved.length) step.state = Object.fromEntries(moved.map((key) => [key, JSON.parse(now[key])]));
    known = now;
    steps.push(Object.keys(step).length ? step : 0);
  }
  return { steps, threw: null };
}

export async function parserCases(scale: number) {
  const tests = recorded();
  const known = new Map<ParserKind, string[]>(KINDS.map((kind) => [kind, []]));
  const basis = [...samples().slice(0, 20), ...tests, ...written()];
  for (const { kind, inputs } of basis) {
    for (const input of inputs) if ('line' in input && input.line.length < 700 && !known.get(kind)!.includes(input.line)) known.get(kind)!.push(input.line);
  }
  const all = [
    ...samples(),
    ...tests,
    ...written(),
    ...sequences(scale),
    ...exports(scale),
    ...KINDS.flatMap((kind, at) => broken(kind, known.get(kind)!, (kind === 'text' ? 20 : 180) * scale, 100 + at)),
  ];
  const lines: string[] = [];
  const places = new Map<string, number>();
  const placeOf = (text: string) => {
    if (!places.has(text)) {
      places.set(text, lines.length);
      lines.push(text);
    }
    return places.get(text)!;
  };
  const cases = all.map((source) => {
    const played = play(source);
    const inputs = source.inputs.map((input) => ('line' in input ? placeOf(input.line) : 'export' in input ? { export: placeOf(input.export), since: input.since } : input.pieces));
    return { from: source.from, kind: source.kind, inputs, ...played };
  });
  return { lines, cases };
}
