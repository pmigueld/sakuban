// A stand-in for the `pi` executable, installed on PATH by the tests as `pi`.
// Answers --version and --list-models, records its arguments and input, appends to work.txt, reads
// its prompt from standard input, and speaks Pi's JSON mode: a session header and session events,
// ending in agent_settled.
// The model name selects the behaviour: ok (the default), fail (a provider error, then exit 0),
// die (exits before any message, as a missing sign-in or unknown model does) or sleep (never
// settles).
// Like Pi, it writes its session file only once it holds a user or assistant message, in
// $FAKE_AGENT_LOG/sessions, so --session of an unknown id fails.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('1.5.2\n');
  process.exit(0);
}
if (args.includes('--list-models')) {
  process.stdout.write('provider   model       context  max-out  thinking  images\n');
  process.stdout.write('fake       fake-model  1M       128K     yes       yes\n');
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
const session = option('--session') ?? option('--session-id');
if (!session) {
  process.stderr.write('fake-pi: no session id\n');
  process.exit(1);
}
if (option('--session') && !existsSync(join(log, 'sessions', session))) {
  process.stderr.write(`No session found matching '${session}'.\n`);
  process.exit(1);
}

const model = option('--model') ?? 'fake-model';
// A model may be written provider/id; the last segment names the behaviour.
const behavior = model.split('/').pop();
emit({ type: 'session', version: 3, id: session, timestamp: new Date().toISOString(), cwd: process.cwd() });
emit({ type: 'agent_start' });
emit({ type: 'turn_start' });

/** The prompt Pi records as a user message; writing it is what creates the session file. */
function saveSession(prompt) {
  const message = { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() };
  emit({ type: 'message_start', message });
  emit({ type: 'message_end', message });
  writeFileSync(join(log, 'sessions', session), 'x');
}

if (behavior === 'die') {
  process.stderr.write('fake-pi: the provider went away\n');
  process.exit(1);
}
if (behavior === 'sleep') {
  saveSession(input.trim() || 'Build it.');
  appendFileSync('work.txt', `${option('--session') ? 'continued' : 'started'} ${runId}\n`);
  setInterval(() => {}, 1000);
} else {
  const usage = {
    input: 12,
    output: 5,
    cacheRead: 3,
    cacheWrite: 2,
    reasoning: 1,
    totalTokens: 23,
    cost: { input: 0.000012, output: 0.000005, cacheRead: 0.000001, cacheWrite: 0.000002, total: 0.00002, totalFromProvider: false },
  };
  const base = { api: 'openai-completions', provider: 'fake', model: behavior === 'ok' ? 'fake-model' : model };
  const start = () =>
    emit({ type: 'message_start', message: { ...base, role: 'assistant', content: [], usage: { ...usage, input: 0, output: 0, totalTokens: 0 }, stopReason: 'pending', timestamp: Date.now() } });
  saveSession(input.trim() || 'Build it.');
  appendFileSync('work.txt', `${option('--session') ? 'continued' : 'started'} ${runId}\n`);

  if (behavior === 'fail') {
    // Two attempts, as Pi retries a provider error: each attempt ends its own agent run.
    const failed = { ...base, role: 'assistant', content: [], usage, stopReason: 'error', errorMessage: 'OpenAI API error (529): overloaded', timestamp: Date.now() };
    start();
    emit({ type: 'message_end', message: failed });
    emit({ type: 'turn_end', message: failed, toolResults: [] });
    emit({ type: 'agent_end', messages: [], willRetry: true });
    emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'OpenAI API error (529): overloaded' });
    emit({ type: 'agent_start' });
    emit({ type: 'turn_start' });
    start();
    emit({ type: 'message_end', message: failed });
    emit({ type: 'turn_end', message: failed, toolResults: [] });
    emit({ type: 'agent_end', messages: [], willRetry: false });
    emit({ type: 'agent_settled', aborted: false });
  } else {
    start();
    emit({ type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Done.' } });
    const message = { ...base, role: 'assistant', content: [{ type: 'text', text: 'Done.' }], usage, stopReason: 'stop', timestamp: Date.now() };
    emit({ type: 'message_end', message });
    emit({ type: 'turn_end', message, toolResults: [] });
    emit({ type: 'agent_end', messages: [message], willRetry: false });
    emit({ type: 'agent_settled', aborted: false });
  }
}
