import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { agentSpecs, buildLaunch, validateEffort, validateModel, type AgentSpec, type LaunchInput, type LaunchIsolation } from '../../../server/agents.ts';
import { createContext, type ServerContext } from '../../../server/context.ts';
import { createParser } from '../../../server/runs/parsers.ts';
import { snapshot } from './parsers.ts';
import { packed, random } from './values.ts';

const fixtures = resolve(import.meta.dirname, '../../../server/test/fixtures');

type Answer = { value: unknown } | { error: string; status: number };

export function answer(error: unknown): Answer {
  const { message, status = 500 } = error as Error & { status?: number };
  return { error: message, status };
}

function attempt(work: () => unknown): Answer {
  try {
    return { value: work() };
  } catch (error) {
    return answer(error);
  }
}

export function scratch<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'sakuban-golden-')));
  return work(folder).finally(() => rmSync(folder, { recursive: true, force: true }));
}

export function place(folder: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
    if (content.startsWith('#!')) chmodSync(join(folder, path), 0o755);
  }
}

export function contextFor(folder: string, config: string): ServerContext {
  place(folder, { 'home/config.json': config, 'workspace/spec/01.md': '# One\n' });
  return createContext(join(folder, 'workspace'), { home: join(folder, 'home') });
}

const shown = (spec: AgentSpec) => ({
  id: spec.id,
  label: spec.label,
  program: spec.program,
  prompt: spec.prompt,
  staticModels: spec.staticModels,
  efforts: spec.efforts,
  isolation: spec.isolation,
  parser: spec.adapter.parser,
  capabilities: spec.adapter.capabilities,
  defaultIsolation: spec.adapter.defaultIsolation,
  defaultModel: spec.adapter.defaultModel(spec),
  env: spec.adapter.env ?? {},
  notFound: spec.adapter.notFound(spec.program),
  readsBack: spec.adapter.readBack !== undefined,
});

const SETTINGS: Record<string, unknown[]> = {
  label: ['Mine', '  Spaced  ', '', '\ufeff', '名前'],
  permissionMode: ['auto', 'acceptEdits', '', 7],
  allowedTools: [[], ['Read'], ['Read', 'Bash(ls *)'], 'Read'],
  disallowedTools: [[], ['WebFetch'], null],
  autoApprove: [true, false, 'false', null],
  extraArgs: [[], ['--profile', 'my profile'], ['--x', 5, null, ''], 'x', { a: 1 }],
  command: [['mine'], ['mine', '--go', '{model}'], ['/opt/m i/ne', '--file={promptFile}', '{model}{model}'], [], [5], 'mine', [5, 'mine', null, '{promptFile}']],
  prompt: ['stdin', 'arg', 'file', 'nope', null],
  sandbox: ['read-only', 'danger-full-access', 'workspace-write', 'invalid', ''],
  parser: ['text', 'claude-stream-json', 'opencode-json', 'pi-json', 'codex-json', 'nope', 1],
  models: [[], ['one'], ['one', 2, 'two'], [3], 'one', ['{promptFile}']],
  isolation: ['off', 'container', 'sandbox', 'vm', 2, null],
};

const IDS = ['claude', 'pi', 'opencode', 'codex', 'mine', '10', '9', '007', 'a_b-c', 'Mine', '-x', '_x', 'a b', '', 'é', 'x'.repeat(40), 'x'.repeat(41), 'toString'];

const WHOLE_CONFIGS = ['{}', '{"agents":null}', '{"agents":[]}', '{"agents":{"claude":null,"mine":5,"other":[],"last":{"command":["z"]}}}', '{"agents":{"b":{"command":["b"]},"a":{"command":["a"]},"b":{"command":["c"]}}}'];

function configs(next: () => number, count: number): string[] {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const one = () => {
    const ids = IDS.filter((id, at) => next() < (at < 4 ? 0.6 : 0.25)).sort(() => next() - 0.5);
    const agents = ids.map((id) => {
      const entries = Object.entries(SETTINGS).filter(([key]) => next() < (key === 'command' && !['claude', 'pi', 'opencode', 'codex'].includes(id) ? 0.9 : 0.4));
      return `${JSON.stringify(id)}:${JSON.stringify(Object.fromEntries(entries.map(([key, values]) => [key, pick(values)])))}`;
    });
    return `{"agents":{${agents.join(',')}}}`;
  };
  return [...WHOLE_CONFIGS, ...Array.from({ length: count }, one)];
}

function launchInput(next: () => number): LaunchInput {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const isolation: LaunchIsolation[] = [
    { mode: 'off' },
    { mode: 'off', sessionDir: '/home/run sessions' },
    { mode: 'container', extensionFile: '/home/pi/tools.ts', sessionDir: '/state/sessions' },
    { mode: 'sandbox' },
  ];
  return {
    model: pick([null, null, '', 'opus', 'provider/a model', '{promptFile}', '{model}']),
    effort: pick([null, null, '', 'low', 'xhigh']),
    sessionId: pick([null, '', '01a28471-dbe7-7d42-abf0-ca1c588324e5', 'ses_x', 'ses_x']),
    resume: next() < 0.5,
    promptFile: pick(['/runs/x.context.txt', '/runs/{model}.txt']),
    prompt: pick(['The whole specification.', 'long '.repeat(200), '']),
    isolation: pick(isolation),
  };
}

const CHOICES = [
  null, '', 'opus', 'provider/model', ' opus', 'opus ', '\ufeffopus', '\u0085opus', 'a\nb', 'a\rb', 'a\0b', '-m', '--', 'a-b', 'x'.repeat(200), 'x'.repeat(201),
  '🙂'.repeat(100), `${'🙂'.repeat(100)}x`, 'low', 'max', 'off', 'minimal', 'LOW', 'xhigh', 'medium high',
];

type Probe = 'version' | 'models' | 'billing';

const OUTPUTS: Record<Probe, Array<string | null>> = {
  version: [null, '', '1.2.3', 'codex-cli 0.95.1\n', '2.1.3-beta.4+b_5 (Claude Code)', '1.2', 'v10.20.30.40-', '1.2.3é', '1..2.3 4.5.6', '1.2.3\n4.5.6', '12345678901234567890.0.1'],
  models: [
    null, '', 'not json', '\n\n',
    'provider  model  context\nanthropic  claude-opus  200K\nopenai   gpt-5\t\tx\n google  gemini pro  1M  yes\nshort  line\n  a  model  b\nprovider  x  y\n',
    'a\u00a0\u00a0b\u2003\u2003c\r\nx  y  z\r\n',
    'anthropic/claude\nopenai/gpt 5\n  padded/model  \n/none\nnone/\na/b/c\n@x.y-z_/ü\nü/x\nprovider/\u00a0x\na/b\r\n',
    '{"models":[{"slug":"a","visibility":"list"},{"slug":"b","visibility":"hide"},{"slug":"","visibility":"list"},{"slug":5,"visibility":"list"},null,3,{"visibility":"list"},{"slug":"c","visibility":"list"}]}',
    '{"models":{"slug":"a"}}', '{"models":null}', 'null', '[]', ' {"models":[{"slug":"\\ud83d\\ude42","visibility":"list"}]}\n',
  ],
  billing: [
    null, '', 'nope', '{"status":"ready","authType":"oauth"}', '{"status":"ready","authType":"api_key"}', '{"status":"missing","authType":"oauth"}', 'null', '[]', '5',
    '{"status":"ready","authType":"oauth"} trailing', '\n{"authType":"oauth","status":"ready","status":"no"}',
  ],
};

const later = (id: string) => (id === 'codex' ? '{"models":[{"slug":"later","visibility":"list"}]}' : 'z  z  z\nz/z\n9.9.9');

async function probes(specs: AgentSpec[]) {
  const cases = [];
  for (const spec of specs) {
    for (const probe of ['version', 'models', 'billing'] as const) {
      for (const [at, output] of OUTPUTS[probe].entries()) {
        const asked: unknown[] = [];
        const run = async (args: string[], timeout: number) => {
          asked.push([args, timeout]);
          return output;
        };
        const { probeVersion, listModels, probeBillingNote } = spec.adapter;
        const ask = { version: probeVersion, models: listModels, billing: probeBillingNote }[probe];
        const executable = `/${spec.id}/${probe}/${at}`;
        const value = ask ? await ask.call(spec.adapter, executable, run) : null;
        const again = ask ? await ask.call(spec.adapter, executable, async () => later(spec.id)) : null;
        cases.push({ agent: spec.id, probe, executable, output, later: later(spec.id), asked, value, again });
      }
    }
  }
  return cases;
}

const THREAD = '01a28471-dbe7-7d42-abf0-ca1c588324e5';
const OTHER_THREAD = '01a28471-dbe7-7d42-abf0-ca1c588324e6';

function sessionLine(next: () => number): string {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const n = Math.floor(next() * 5);
  const usage = {
    input_tokens: 50 * n, cached_input_tokens: 30 * n, output_tokens: 10 * n, reasoning_output_tokens: n, cache_write_input_tokens: 2 * n, total_tokens: 60 * n,
  };
  const count = (info: unknown) => ({ type: 'event_msg', payload: { type: 'token_count', info } });
  return pick([
    () => JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
    () => JSON.stringify(count({ total_token_usage: usage })),
    () => JSON.stringify(count({ total_token_usage: usage })),
    () => JSON.stringify(count({ total_token_usage: usage })),
    () => JSON.stringify(count({ total_token_usage: { total_tokens: 60 * n } })),
    () => JSON.stringify(count({ total_token_usage: { ...usage, total_tokens: String(n), input_tokens: 'x' } })),
    () => JSON.stringify(count({ total_token_usage: { ...usage, input_tokens: null, output_tokens: 'x' } })),
    () => JSON.stringify(count(null)),
    () => JSON.stringify({ type: 'turn_context', payload: { model: pick(['gpt', 'gpt-next', '', 5, null]) } }),
    () => JSON.stringify({ type: 'turn_context', payload: { model: 'gpt' } }),
    () => JSON.stringify({ type: 'response_item', payload: { type: 'token_count', info: { total_token_usage: usage } } }),
    () => pick(['broken', 'null', '[]', '5', '', '"x"', '{"type":"event_msg"}', '{"type":"event_msg","payload":null}', '{"type":"turn_context","payload":[]}']),
  ])();
}

const FED: Record<string, string[]> = {
  nothing: [],
  resumed: readFileSync(join(fixtures, 'codex-resumed.jsonl'), 'utf8').split('\n'),
  counted: ['{"type":"turn.completed","usage":{"input_tokens":10}}'],
};

async function codexSessions(spec: AgentSpec, next: () => number, count: number) {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const cases = [];
  for (let at = 0; at < count; at++) {
    const files: Record<string, string> = {};
    const misnamed = [`rollout-t-${OTHER_THREAD}.jsonl`, `${THREAD}.jsonl`, `rollout-${THREAD}.jsonl.zst`];
    const named = () => (next() < 0.8 ? `rollout-t-${THREAD}.jsonl` : pick(misnamed));
    const folder = () =>
      next() < 0.7
        ? pick(['sessions/2026/12/17', 'sessions/2026/12/18', 'sessions/2025/01/02', 'archived_sessions'])
        : pick(['sessions/2026/12', 'sessions/2026/1/17', 'sessions/other/12/17', 'archived_sessions/2026/12/17']);
    for (let made = Math.floor(next() * 4); made >= 0; made--) {
      const lines = Array.from({ length: Math.floor(next() * 12) }, () => sessionLine(next));
      const path = `${folder()}/${named()}`;
      if (!Object.keys(files).some((known) => dirname(known) === dirname(path))) files[path] = lines.join(pick(['\n', '\n', '\r\n'])) + pick(['', '\n']);
    }
    const fed = pick(Object.keys(FED));
    const since = pick([null, 0, 1790000000000]);
    const session = next() < 0.9 ? THREAD : pick([THREAD.toUpperCase(), null, '', '../bad', `${THREAD}\n`]);
    const kind = next() < 0.95 ? 'codex-json' : 'text';
    cases.push(
      await scratch(async (home) => {
        place(home, files);
        const parser = createParser(kind);
        for (const line of FED[fed]) parser.feed(line);
        const outcome = await spec.adapter.readBack!({ executable: 'codex', cwd: home, env: { CODEX_HOME: home }, sessionId: session, sinceMs: since, parser });
        return { files, kind, fed, since, session, outcome, state: snapshot(parser) };
      })
    );
  }
  return cases;
}

const EXPORTER = [
  '#!/bin/sh',
  'here="${0%/*}"',
  '{ for part in "$@"; do printf "%s\\n" "$part"; done; pwd -P; printf "%s %s %s\\n" "$OPENCODE_DISABLE_PROJECT_CONFIG" "$OPENCODE_CONFIG_PROJECT_DISABLE" "$MARK"; } > "$here/asked"',
  'if read -r line; then echo "input $line" >> "$here/asked"; fi',
].join('\n');

const record = readFileSync(join(fixtures, 'opencode-export.json'), 'utf8');

async function opencodeExports(spec: AgentSpec) {
  const answers: Record<string, string> = {
    whole: `cat "$here/export.json"`,
    'whole, then a failure': `cat "$here/export.json"; exit 3`,
    failure: 'exit 1',
    nothing: 'exit 0',
    'not json': 'echo "not json"',
    'half of it': 'read -r first < "$here/export.json"; echo "$first"',
    'null': 'echo null',
    'ended by a signal': 'cat "$here/export.json"; kill -9 $$',
  };
  const cases = [];
  for (const [name, body] of Object.entries(answers)) {
    for (const since of [null, 1]) {
      cases.push(await exported(spec, name, { opencode: `${EXPORTER}\n${body}\n`, 'export.json': record }, 'ses_export', since, 'opencode-json'));
    }
  }
  const files = { opencode: `${EXPORTER}\ncat "$here/export.json"\n`, 'export.json': record };
  for (const session of [null, '', 'bad id', '../x', 'x'.repeat(200), 'x'.repeat(201), '-x', 'a\n']) {
    cases.push(await exported(spec, 'session', files, session, null, 'opencode-json'));
  }
  for (const kind of ['text', 'claude-stream-json'] as const) cases.push(await exported(spec, 'parser', files, 'ses_export', null, kind));
  cases.push(await exported(spec, 'no program', { 'export.json': record }, 'ses_export', null, 'opencode-json'));
  return cases;
}

function exported(spec: AgentSpec, name: string, files: Record<string, string>, session: string | null, since: number | null, kind: 'opencode-json' | 'text' | 'claude-stream-json') {
  return scratch(async (folder) => {
    place(folder, files);
    const parser = createParser(kind);
    const env = { PATH: '/usr/bin:/bin', MARK: 'kept', OPENCODE_DISABLE_PROJECT_CONFIG: '0' };
    const outcome = await spec.adapter.readBack!({ executable: join(folder, 'opencode'), cwd: folder, env, sessionId: session, sinceMs: since, parser });
    const asked = await Bun.file(join(folder, 'asked')).text().catch(() => null);
    return { name, script: files.opencode ?? null, session, since, kind, outcome, asked: asked && asked.replaceAll(folder, '<here>'), state: snapshot(parser) };
  });
}

export async function adapterCases(scale: number) {
  const next = random(20261226);
  const launches = await scratch(async (folder) => {
    const cases = [];
    for (const config of configs(next, 40 * scale)) {
      const specs = agentSpecs(contextFor(folder, config));
      const launches = specs.flatMap((spec) =>
        Array.from({ length: 4 }, () => {
          const input = launchInput(next);
          return { agent: spec.id, input: { ...input, prompt: input.prompt.length }, plan: packed(attempt(() => buildLaunch(spec, input))) };
        })
      );
      cases.push({ config, specs: specs.map(shown), launches });
    }
    return cases;
  });
  return scratch(async (folder) => {
    const specs = agentSpecs(contextFor(folder, '{"agents":{"mine":{"label":"Mine","command":["mine"],"models":["one"]}}}'));
    const named = (id: string) => specs.find((spec) => spec.id === id)!;
    return {
      launches,
      models: CHOICES.map((choice) => [choice, attempt(() => validateModel(choice))]),
      efforts: specs.flatMap((spec) => CHOICES.map((choice) => [spec.id, choice, attempt(() => validateEffort(spec, choice))])),
      probes: await probes(specs),
      fed: FED,
      codexSessions: await codexSessions(named('codex'), next, 120 * scale),
      export: record,
      opencodeExports: await opencodeExports(named('opencode')),
    };
  });
}
