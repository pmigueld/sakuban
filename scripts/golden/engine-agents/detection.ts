import { chmodSync, readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { agentEnv, findExecutable, getAgent, listAgents } from '../../../server/agents.ts';
import { createContext } from '../../../server/context.ts';
import { forgetIsolationReadiness, missingDockerMessage, stoppedDockerMessage } from '../../../server/isolation.ts';
import { answer, contextFor, place, scratch } from './adapters.ts';

type Step = 'list' | 'new context' | 'forget' | `get ${string}`;

interface Scenario {
  name: string;
  files?: Record<string, string>;
  plain?: string[];
  links?: Record<string, string>;
  path?: string;
  env?: Record<string, string>;
  config?: unknown;
  steps?: Step[];
}

const CALLED = [
  '#!/bin/sh',
  'here="${0%/*}/.."',
  `{ printf '%s' "\${0##*/}"; printf ' [%s]' "$@"; printf ' in %s off=%s,%s\\n' "$(pwd -P)" "$OPENCODE_DISABLE_PROJECT_CONFIG" "$OPENCODE_CONFIG_PROJECT_DISABLE"; } >> "$here/calls.\${0##*/}"`,
].join('\n');

const standIn = (answers: Record<string, string>): string => {
  const cases = Object.entries(answers).map(([first, body]) => `  ${first}) ${body} ;;`);
  return [CALLED, 'case "$1" in', ...cases, '  *) echo "unexpected $*" >&2; exit 64 ;;', 'esac', ''].join('\n');
};

const says = (text: string) => `/bin/cat <<'END'\n${text}\nEND\n`;

const CLAUDE = standIn({ '--version': 'echo "2.1.3 (Claude Code)"' });
const PI = standIn({
  '--version': 'echo 0.70.2',
  '--list-models': says('provider  model  context\nanthropic  claude-opus  200K\nopenai  gpt-5  1M'),
  auth: `echo '{"status":"ready","authType":"oauth"}'`,
});
const OPENCODE = standIn({ '--version': 'echo 1.18.0', models: says('provider/model\nnot a model\nother/one') });
const CODEX = standIn({ '--version': 'echo codex-cli 0.95.1', debug: `echo '{"models":[{"slug":"gpt","visibility":"list"}]}'` });
const DOCKER = standIn({ version: 'echo 29.0.1' });
const SBX = standIn({ ls: `echo '{"sandboxes":[]}'` });

const AGENTS = { 'bin/claude': CLAUDE, 'bin/pi': PI, 'bin/opencode': OPENCODE, 'bin/codex': CODEX };
const failing = (first: string, body: string) => standIn({ [first]: body });
const only = (id: string, isolation: string) => ({ agents: { [id]: { isolation } } });

const SCENARIOS: Scenario[] = [
  { name: 'nothing is installed' },
  { name: 'no PATH at all', path: 'none' },
  { name: 'everything is installed', files: { ...AGENTS, 'bin/docker': DOCKER, 'bin/sbx': SBX } },
  { name: 'no docker', files: AGENTS },
  { name: 'docker is stopped', files: { ...AGENTS, 'bin/docker': failing('version', `printf '\\n  \\n  Cannot connect to the Docker daemon.  \\nIs it running?\\n' >&2; exit 1`) } },
  { name: 'docker fails without a word', files: { ...AGENTS, 'bin/docker': failing('version', 'exit 1') } },
  { name: 'docker fails with blank lines', files: { ...AGENTS, 'bin/docker': failing('version', `printf ' \\n\\n' >&2; exit 1`) } },
  { name: 'docker is ended by a signal', files: { ...AGENTS, 'bin/docker': failing('version', 'kill -9 $$') } },
  { name: 'docker warns and answers', files: { ...AGENTS, 'bin/docker': failing('version', 'echo "a warning" >&2; echo 29') } },
  { name: 'docker prints without end', files: { ...AGENTS, 'bin/docker': failing('version', '/usr/bin/yes') } },
  { name: 'docker is named in the settings', files: { ...AGENTS, 'tools/my docker': DOCKER }, config: { container: { docker: '<here>/tools/my docker' } } },
  { name: 'the docker named in the settings is missing', files: { ...AGENTS, 'bin/docker': DOCKER }, config: { container: { docker: '<here>/tools/none' } } },
  { name: 'the docker named in the settings cannot be run', files: AGENTS, plain: ['tools/docker'], config: { container: { docker: '<here>/tools/docker' } } },
  { name: 'the docker named in the settings is relative', files: AGENTS, config: { container: { docker: 'tools/docker' } } },
  { name: 'claude in a sandbox', files: { ...AGENTS, 'bin/sbx': SBX }, config: only('claude', 'sandbox') },
  { name: 'claude in a sandbox without the sandbox tool', files: AGENTS, config: only('claude', 'sandbox') },
  { name: 'the sandbox tool is not signed in', files: { ...AGENTS, 'bin/sbx': failing('ls', 'echo "  not signed in" >&2; exit 1') }, config: only('claude', 'sandbox') },
  { name: 'the sandbox tool fails without a word', files: { ...AGENTS, 'bin/sbx': failing('ls', 'exit 2') }, config: only('claude', 'sandbox') },
  { name: 'the sandbox tool is named in the settings', files: { ...AGENTS, 'tools/sbx': SBX }, config: { ...only('claude', 'sandbox'), sandbox: { sbx: '<here>/tools/sbx' } } },
  { name: 'claude cannot run in a container', files: { ...AGENTS, 'bin/docker': DOCKER }, config: only('claude', 'container') },
  { name: 'pi on the machine', files: AGENTS, config: only('pi', 'off') },
  { name: 'pi cannot run in a sandbox', files: AGENTS, config: only('pi', 'sandbox') },
  { name: 'codex cannot run in a sandbox', files: AGENTS, config: only('codex', 'sandbox') },
  { name: 'opencode cannot run in a container', files: AGENTS, config: only('opencode', 'container') },
  {
    name: 'agents of the author',
    files: { 'bin/mine': CLAUDE, 'tools/mine': CLAUDE },
    config: {
      agents: {
        found: { label: 'Found', command: ['mine', '--go'], models: ['one', 'two'] },
        absolute: { command: ['<here>/tools/mine'] },
        relative: { command: ['tools/mine'] },
        missing: { command: ['nothing-like-it'], models: ['one'] },
        contained: { label: 'Contained', command: ['mine'], isolation: 'container' },
      },
    },
  },
  {
    name: 'the programs fail',
    files: {
      'bin/claude': standIn({ '--version': 'echo 1.2.3; exit 1' }),
      'bin/pi': standIn({ '--version': 'kill -9 $$', '--list-models': 'echo "a  b  c"; exit 1', auth: 'exit 1' }),
      'bin/opencode': standIn({ '--version': 'echo 1.2.3 >&2', models: 'exit 3' }),
      'bin/codex': standIn({ '--version': 'echo none', debug: 'exit 1' }),
    },
    config: only('pi', 'off'),
  },
  {
    name: 'a program prints too much',
    files: {
      'bin/claude': standIn({ '--version': 'echo 1.2.3; /usr/bin/yes' }),
      'bin/codex': standIn({ '--version': 'echo 1.2.3; /usr/bin/head -c 4194303 /dev/zero', debug: 'exit 1' }),
      'bin/opencode': standIn({ '--version': 'printf 1.2.3; /usr/bin/head -c 4194299 /dev/zero', models: 'echo a/b' }),
    },
  },
  {
    name: 'a program reads its input',
    files: { 'bin/claude': standIn({ '--version': 'if read -r line; then echo "9.9.9 $line"; else echo 1.0.0; fi' }) },
  },
  { name: 'names on the PATH that cannot be run', files: { 'bin/claude/file': 'x', 'more/claude': CLAUDE }, plain: ['bin/codex', 'more/codex'], path: '<here>/bin:<here>/more' },
  { name: 'the PATH is odd', files: { 'more/claude': CLAUDE, 'more/pi': PI }, path: '::<here>/none:<here>/more/../more//:' },
  { name: 'the first on the PATH wins', files: { 'bin/claude': CLAUDE, 'more/claude': standIn({ '--version': 'echo 9.9.9' }) }, path: '<here>/bin:<here>/more' },
  { name: 'a link to a program', files: { 'more/real': CLAUDE }, links: { 'bin-claude': 'more/real' }, config: { agents: { linked: { command: ['<here>/bin-claude'] } } } },
  { name: 'opencode with switches in the environment', files: AGENTS, env: { OPENCODE_DISABLE_PROJECT_CONFIG: '0', OPENCODE_CONFIG_PROJECT_DISABLE: '' }, config: only('pi', 'off') },
  { name: 'asked twice', files: { ...AGENTS, 'bin/docker': DOCKER }, steps: ['list', 'list', 'get claude', 'get pi'] },
  { name: 'asked by two contexts', files: { ...AGENTS, 'bin/docker': DOCKER }, steps: ['get pi', 'new context', 'get pi'] },
  { name: 'readiness is forgotten', files: { ...AGENTS, 'bin/docker': DOCKER }, steps: ['get pi', 'forget', 'get pi', 'new context', 'get pi'] },
  { name: 'agents nobody has', files: AGENTS, steps: ['get nobody', 'get ', `get ${'x'.repeat(80)}`, 'get constructor', 'get CLAUDE', 'get claude'] },
];

const FOUND: Array<[string, string]> = [
  ['tool', '<here>/bin'], ['tool', '<here>/bin/'], ['tool', '<here>//bin'], ['tool', '<here>/more:<here>/bin'], ['tool', '<here>/more/../bin'], ['tool', ''], ['tool', ':'],
  ['tool', '<here>/none::<here>/bin:'], ['plain', '<here>/bin'], ['folder', '<here>/bin'], ['link', '<here>/bin'], ['broken', '<here>/bin'], ['', '<here>/bin'], ['.', '<here>/bin'],
  ['..', '<here>/bin'], ['<here>/bin/tool', ''], ['<here>/bin/plain', ''], ['<here>/bin/folder', ''], ['<here>/bin/link', ''], ['<here>/bin/none', '<here>/bin'], ['./tool', '<here>/bin'],
  ['bin/tool', '<here>'], ['tool\0', '<here>/bin'], ['Tool with space', '<here>/bin'],
];

const PARENT = {
  OLDPWD: '/old', INIT_CWD: '/init', PWD: '/here', SAKUBAN_RUN_ID: 'parent', KEPT: 'yes', EMPTY: '', CODEX_HOME: '/codex', CODEX_THREAD_ID: 'x', CODEX_SESSION_ID: 'x',
  CODEX_SANDBOX: 'x', CODEX_SANDBOX_NETWORK_DISABLED: 'x', CLAUDECODE: 'x', CLAUDE_CODE_ENTRYPOINT: 'x', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_CHILD_SESSION: 'x',
  CLAUDE_CODE_SESSION_ATTENDED: 'x', CLAUDE_CODE_MESSAGING_SOCKET: 'x', CLAUDE_CODE_MESSAGING_TOKEN: 'x', CLAUDE_CODE_SSE_PORT: 'x', CLAUDE_CODE_EXECPATH: 'x', CLAUDE_PID: 'x',
  CLAUDE_EFFORT: 'x', CLAUDE_CONFIG_DIR: '/claude', ANTHROPIC_API_KEY: 'theirs',
};

export async function within<T>(env: Record<string, string | undefined>, work: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const put = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  put(env);
  return work().finally(() => put(before));
}

function play(scenario: Scenario) {
  return scratch(async (here) => {
    const placed = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll('<here>', here)) as T;
    const { files = {}, plain = [], links = {}, env = {}, config = {}, steps = ['list'] } = scenario;
    place(here, files);
    place(here, Object.fromEntries(plain.map((path) => [path, 'x'])));
    for (const path of plain) chmodSync(join(here, path), 0o644);
    for (const [path, target] of Object.entries(links)) symlinkSync(join(here, target), join(here, path));
    const path = scenario.path === 'none' ? undefined : placed(scenario.path ?? '<here>/bin');
    return within({ PATH: path, ...env }, async () => {
      let ctx = contextFor(here, JSON.stringify(placed(config)));
      const answers: unknown[] = [];
      for (const step of steps) {
        try {
          if (step === 'list') answers.push({ value: await listAgents(ctx) });
          else if (step === 'forget') forgetIsolationReadiness();
          else if (step === 'new context') ctx = createContext(ctx.root, { home: ctx.home });
          else {
            const { info, executable, spec } = await getAgent(ctx, step.slice(4));
            answers.push({ value: { info, executable, id: spec.id } });
          }
        } catch (error) {
          answers.push(answer(error));
        }
      }
      const logs = readdirSync(here).filter((name) => name.startsWith('calls.')).sort();
      const calls = logs.flatMap((name) => readFileSync(join(here, name), 'utf8').trim().split('\n'));
      const mode = statSync(ctx.stateDir, { throwIfNoEntry: false })?.mode;
      const said = { answers, calls, stateMode: mode === undefined ? null : mode & 0o777 };
      const told = JSON.stringify(said).replaceAll(ctx.stateDir, '<state>').replaceAll(here, '<here>').replaceAll(` in ${process.cwd()} `, ' in <started> ');
      return { ...scenario, config: JSON.stringify(config), steps, said: JSON.parse(told) as typeof said };
    });
  });
}

function found() {
  const files = { 'bin/tool': '#!/bin/sh\n', 'bin/Tool with space': '#!/bin/sh\n', 'bin/plain': 'x', 'bin/folder/x': 'x', 'more/x': 'x' };
  const links = { 'bin/link': 'bin/tool', 'bin/broken': 'bin/none' };
  return scratch(async (here) => {
    place(here, files);
    for (const [path, target] of Object.entries(links)) symlinkSync(join(here, target), join(here, path));
    const cases = FOUND.map(([program, path]) => {
      const file = findExecutable(program.replaceAll('<here>', here), path.replaceAll('<here>', here));
      return [program, path, file?.replaceAll(here, '<here>') ?? null];
    });
    return { files, links, cases };
  });
}

function inherited() {
  return within(PARENT, async () => {
    const env = agentEnv('sakuban-20260102-030405678-abc123', '/work/tree');
    const known = Object.entries(env).filter(([key]) => key in PARENT);
    return { given: PARENT, runId: 'sakuban-20260102-030405678-abc123', cwd: '/work/tree', env: Object.fromEntries(known) };
  });
}

export async function detectionCases() {
  const scenarios = [];
  for (const scenario of SCENARIOS) {
    forgetIsolationReadiness();
    scenarios.push(await play(scenario));
  }
  const systems = ['darwin', 'linux', 'win32'] as const;
  return {
    scenarios,
    found: await found(),
    inherited: await inherited(),
    docker: systems.map((system) => ({ system, missing: missingDockerMessage(system), stopped: stoppedDockerMessage('', system), detailed: stoppedDockerMessage('why', system) })),
  };
}
