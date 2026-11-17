// A stand-in for a coding agent, used by the engine tests. It speaks Claude Code's stream-json.
//
//   node fake-agent.mjs <scenario>        (the scenario arrives as the "model")
//
// It reads the context on stdin, records it in $FAKE_AGENT_LOG/<run id>.stdin.txt, then:
//   ok          writes and commits src/feature.txt, leaves notes.txt uncommitted, succeeds
//   spec        like ok, and also edits spec/01-intro.md (a proposal)
//   fail        reports an error result and exits 1
//   sleep       writes partial.txt, then waits a minute (to be cancelled, timed out or killed)
//   sleep-short waits 1.5 s, then behaves like ok
//   die         writes partial.txt and some output, then is killed in the middle of its stream
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scenario = process.argv[2] ?? 'ok';
const runId = process.env.SAKUBAN_RUN_ID ?? 'unknown';
const input = readFileSync(0, 'utf8');
if (process.env.FAKE_AGENT_LOG) {
  mkdirSync(process.env.FAKE_AGENT_LOG, { recursive: true });
  writeFileSync(join(process.env.FAKE_AGENT_LOG, `${runId}.stdin.txt`), input);
  writeFileSync(join(process.env.FAKE_AGENT_LOG, `${runId}.cwd.txt`), process.cwd());
  // Some real agents trust $PWD over their working directory, so record what they would see.
  writeFileSync(join(process.env.FAKE_AGENT_LOG, `${runId}.pwd.txt`), `${process.env.PWD ?? ''}\n${process.env.OLDPWD ?? ''}\n${process.env.INIT_CWD ?? ''}`);
}

const session = '11111111-1111-4111-8111-111111111111';
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const usage = (input_tokens, output_tokens, read, write) => ({
  input_tokens,
  output_tokens,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
});

emit({ type: 'system', subtype: 'init', session_id: session, model: 'fake-model-1', permissionMode: 'auto', apiKeySource: 'none', claude_code_version: '0.0.0' });

function work() {
  mkdirSync('src', { recursive: true });
  writeFileSync('src/feature.txt', `feature for ${runId}\nline two\n`);
  execFileSync('git', ['add', 'src/feature.txt']);
  execFileSync('git', ['commit', '-q', '-m', 'Add feature'], { stdio: 'ignore' });
  writeFileSync('notes.txt', 'left uncommitted\n');
  if (scenario === 'spec') appendFileSync('spec/01-intro.md', '\nA proposed clarification.\n');
}

function finish() {
  // One API message split over two content blocks, repeating the same id and usage.
  emit({ type: 'assistant', message: { id: 'msg_a', model: 'fake-model-1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git commit -m "Add feature"' } }], usage: usage(3, 10, 100, 50) }, parent_tool_use_id: null, session_id: session });
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'committed', is_error: false }] }, session_id: session });
  emit({ type: 'assistant', message: { id: 'msg_b', model: 'fake-model-1', content: [{ type: 'thinking', thinking: 'Done, summarise.' }], usage: usage(2, 4, 200, 0) }, session_id: session });
  emit({ type: 'assistant', message: { id: 'msg_b', model: 'fake-model-1', content: [{ type: 'text', text: 'Built the feature. Checked by reading it back.' }], usage: usage(2, 4, 200, 0) }, session_id: session });
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 2,
    result: 'Built the feature. Checked by reading it back.',
    total_cost_usd: 0.0125,
    usage: usage(5, 14, 300, 50),
    modelUsage: {
      'fake-model-1': { inputTokens: 50, outputTokens: 140, cacheReadInputTokens: 300, cacheCreationInputTokens: 50, costUSD: 0.01, thinkingTokens: 7 },
      'fake-helper': { inputTokens: 5, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.0025 },
    },
    session_id: session,
  });
}

if (scenario === 'fail') {
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, session_id: session });
  process.exit(1);
} else if (scenario === 'sleep') {
  writeFileSync('partial.txt', 'half done\n');
  setTimeout(() => process.exit(0), 60_000);
} else if (scenario === 'die') {
  writeFileSync('partial.txt', 'half done\n');
  emit({ type: 'assistant', message: { id: 'msg_a', model: 'fake-model-1', content: [{ type: 'text', text: 'Working on it.' }], usage: usage(3, 10, 0, 0) }, session_id: session });
  process.kill(process.pid, 'SIGKILL');
} else if (scenario === 'sleep-short') {
  setTimeout(() => {
    work();
    finish();
  }, 1500);
} else {
  work();
  finish();
}
