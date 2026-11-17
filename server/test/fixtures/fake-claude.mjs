// A stand-in for the `claude` executable, installed on PATH by the tests as `claude`.
// Answers --version, records its arguments and input, appends to work.txt, and speaks stream-json.
// The model `limit` stops on a usage limit unless the session is resumed.
// Remembers created sessions in $FAKE_AGENT_LOG/sessions so --resume of an unknown id fails.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('9.9.9 (Claude Code)\n');
  process.exit(0);
}
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const log = process.env.FAKE_AGENT_LOG ?? '.';
const runId = process.env.SAKUBAN_RUN_ID ?? 'unknown';
mkdirSync(join(log, 'sessions'), { recursive: true });
const input = readFileSync(0, 'utf8');
writeFileSync(join(log, `${runId}.args.json`), JSON.stringify(args));
writeFileSync(join(log, `${runId}.stdin.txt`), input);

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const resume = option('--resume');
const session = resume ?? option('--session-id');
if (resume && !existsSync(join(log, 'sessions', resume))) {
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: `No conversation found with session ID: ${resume}` });
  process.exit(1);
}
writeFileSync(join(log, 'sessions', session), 'x');
const model = option('--model') ?? 'claude-default';
emit({ type: 'system', subtype: 'init', session_id: session, model: `claude-${model}-test`, permissionMode: option('--permission-mode'), apiKeySource: 'none', claude_code_version: '9.9.9' });
appendFileSync('work.txt', `${resume ? 'continued' : 'started'} ${runId}\n`);
// The model "limit" runs into the five-hour usage limit on its first turn, as Claude Code reports it,
// and leaves its work uncommitted; resumed, it carries on.
if (model === 'limit' && !resume) {
  emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1790000000, rateLimitType: 'five_hour' }, session_id: session });
  emit({ type: 'assistant', message: { id: `msg_${runId}_limit`, model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 3pm" }], usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, error: 'rate_limit', session_id: session });
  emit({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, terminal_reason: 'api_error', num_turns: 1, result: "You've hit your 5-hour limit · resets 3pm", total_cost_usd: 0, modelUsage: {}, session_id: session });
  process.exit(1);
}
emit({ type: 'assistant', message: { id: `msg_${runId}`, model: `claude-${model}-test`, content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 1, output_tokens: 2 } }, session_id: session });
emit({
  type: 'result',
  subtype: 'success',
  is_error: false,
  num_turns: 1,
  result: resume ? 'Updated for the new specification.' : 'Built it.',
  total_cost_usd: 0.001,
  modelUsage: { [`claude-${model}-test`]: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40, costUSD: 0.001 } },
  session_id: session,
});
