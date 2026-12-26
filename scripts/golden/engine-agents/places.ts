import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emptyUsage, type IsolationMode, type Run, type RunIsolation } from '../../../src/core/types.ts';
import { createContext, type ServerContext } from '../../../server/context.ts';
import { repoInfo, type RepoPaths } from '../../../server/git.ts';
import { checkoutGuards, collectPlace, denyRules, hostOf, leftoversMessage, makePlace, placeExists, placeName, preparePlace, remoteHosts, removePlace, stopPlace } from '../../../server/runs/places.ts';
import { answer, place, scratch } from './adapters.ts';
import { within } from './detection.ts';
import { packed, random } from './values.ts';

const RUN_ID = '20260102-030405678-abc123';
const NAME = `sakuban-${RUN_ID}`;
const BRANCH = 'sakuban/intro-1';

const LOGGED = [
  '#!/bin/sh',
  'cd "${0%/*}/.." || exit 70',
  `{ printf '%s' "\${0##*/}"; for part in "$@"; do printf '\\037%s' "$part"; done; printf '\\036'; } >> calls`,
  `/usr/bin/env | while IFS= read -r line; do case "$line" in [A-Z_]*=*) echo "\${line%%=*}";; esac; done >> "received"`,
  'export GIT_AUTHOR_DATE=2026-01-02T03:04:05Z GIT_COMMITTER_DATE=2026-01-02T03:04:05Z',
  'if [ -f "rules.${0##*/}" ]; then . "./rules.${0##*/}"; fi',
  'last() { for last; do :; done; }',
].join('\n');

const DOCKER = [
  LOGGED,
  'mkdir -p docker/volumes docker/containers',
  'inside() {',
  '  script=$(printf "%s\\n" "$1" | sed -e "s#/work/#$volume/#g" -e "s#/tmp/base.bundle#$volume/base.bundle#g"); shift',
  '  exec sh -c "$script" "$@"',
  '}',
  'case "$1 $2" in',
  '  "image inspect") [ -f docker/image ] && { echo sha256:1; exit 0; }; echo "Error: No such image" >&2; exit 1 ;;',
  '  "pull --quiet") : > docker/image; exit 0 ;;',
  '  "volume create") last "$@"; mkdir "docker/volumes/$last"; echo "${4#*=}" > "docker/volumes/$last.label"; echo "$last"; exit 0 ;;',
  '  "volume rm") last "$@"; rm -rf "docker/volumes/$last" "docker/volumes/$last.label"; exit 0 ;;',
  '  "volume inspect") last "$@"; [ -d "docker/volumes/$last" ] && { case "$*" in *Labels*) cat "docker/volumes/$last.label" ;; *) echo "$last" ;; esac; exit 0; }; echo "Error response from daemon: get $last: no such volume" >&2; exit 1 ;;',
  '  "container inspect") last "$@"; [ -d "docker/containers/$last" ] && { case "$*" in *Labels*) cat "docker/containers/$last.label" ;; *) echo c0ffee ;; esac; exit 0; }; echo "Error: No such container: $last" >&2; exit 1 ;;',
  '  "rm --force") last "$@"; [ -d "docker/containers/$last" ] || { echo "Error: No such container: $last" >&2; exit 0; }; rmdir "docker/containers/$last"; rm -f "docker/containers/$last.label"; exit 0 ;;',
  '  "exec --user") volume="$PWD/docker/volumes/$4"; shift 6; inside "$@" ;;',
  '  run*) shift ;;',
  '  *) echo "unexpected $*" >&2; exit 64 ;;',
  'esac',
  'while [ "$1" != --entrypoint ]; do',
  '  case "$1" in',
  '    -e) shift; export "$1" ;;',
  '    -v) shift; volume="$PWD/docker/volumes/${1%%:*}" ;;',
  '    --name) shift; name=$1 ;;',
  '    --label) shift; label=${1#*=} ;;',
  '  esac',
  '  shift',
  'done',
  'entry=$2; shift 3',
  '[ -d "$volume" ] || { echo "no volume $volume" >&2; exit 125; }',
  'case "$entry" in',
  '  chown) exit 0 ;;',
  '  sleep) mkdir "docker/containers/$name"; echo "$label" > "docker/containers/$name.label"; echo; echo " c0ffee "; exit 0 ;;',
  '  git) cd "$volume/repo" && exec git "$@" ;;',
  '  sh) shift; [ -d "$volume/repo" ] && cd "$volume/repo"; inside "$@" ;;',
  'esac',
  'exit 65',
  '',
].join('\n');

const SBX = [
  LOGGED,
  'mkdir -p sbx',
  'case "$1" in',
  '  create)',
  '    while [ $# -gt 1 ]; do [ "$1" = --name ] && name=$2; shift; done',
  '    mkdir "sbx/$name" && HOME=/nowhere git clone -q "$1" "sbx/$name/repo" && git -C "$1" remote add "sandbox-$name" "$PWD/sbx/$name/repo"; exit $? ;;',
  '  run) last "$@"; [ -d "sbx/$last" ] || { echo "no sandbox $last" >&2; exit 1; }; : > "sbx/$last/running"; exit 0 ;;',
  '  stop) [ -d "sbx/$2" ] || { echo "no sandbox $2" >&2; exit 1; }; rm -f "sbx/$2/running"; exit 0 ;;',
  '  rm) rm -rf "sbx/$3"; exit 0 ;;',
  '  ls) printf "["; first=; for one in sbx/*; do [ -d "$one" ] && { printf "%s{\\"name\\":\\"%s\\"}" "$first" "${one#sbx/}"; first=,; }; done; echo "]"; exit 0 ;;',
  '  exec) shift 2; while [ "$1" = -e ]; do export "$2"; shift 2; done; cd "sbx/$1/repo" && shift 2 && exec "$@" ;;',
  'esac',
  'echo "unexpected $*" >&2; exit 64',
  '',
].join('\n');

const SETUP = [
  'mkdir -p author tmp home docker tools',
  ': > docker/image',
  "printf '[commit]\\n\\tgpgsign = false\\n[gc]\\n\\tauto = 0\\n[maintenance]\\n\\tauto = false\\n' > author/.gitconfig",
  'git init -q -b main workspace',
  'cd workspace',
  "git config user.name 'Test Author'",
  'git config user.email author@example.com',
  'mkdir -p spec packages/app',
  "printf '# Intro\\n' > spec/01-intro.md",
  "printf 'app\\n' > packages/app/a.txt",
  'git add -A',
  'git commit -q -m Initial',
  `git worktree add -q -b ${BRANCH} ../tree HEAD`,
].join('\n');

const LINKED = ['git', 'sh', 'cat', 'rm', 'rmdir', 'mkdir', 'sed', 'touch', 'find', 'basename'];

type Step =
  | 'make' | 'collect' | 'exists' | 'stop' | 'remove'
  | { prepare: string }
  | { shell: string }
  | { rules: { docker?: string; sbx?: string } }
  | { stored: RunIsolation }
  | { run: Partial<Run> };

interface Scenario {
  name: string;
  mode?: Exclude<IsolationMode, 'off'>;
  config?: unknown;
  rules?: { docker?: string; sbx?: string };
  shell?: string;
  run?: Partial<Run>;
  program?: string;
  steps: Step[];
}

const TOOLS = { container: { docker: '<here>/tools/docker' }, sandbox: { sbx: '<here>/tools/sbx' } };
const rule = (starts: string, body: string) => `case "$*" in ${starts}) ${body} ;; esac`;
const refuses = (starts: string, words = 'the daemon said no', code = 1) => rule(starts, `echo "${words}" >&2; exit ${code}`);
const long = String.raw`printf 'one\n\n  two  \nthree\nfour\n' >&2; exit 7`;
const silent = (starts: string) => rule(starts, 'exit 3');
const signalled = (starts: string) => rule(starts, 'kill -9 $$');

const WORK_IN = (folder: string) => [
  `cd ${folder}`,
  "printf 'done\\n' > packages/app/feature.txt",
  'git add -A',
  'git -c user.name=Agent -c user.email=agent@example.com commit -q -m "agent: feature"',
  "printf 'left\\n' > left.txt",
].join('\n');
const IN_VOLUME = `docker/volumes/${NAME}/repo`;
const IN_SANDBOX = `sbx/${NAME}/repo`;
const HOSTILE = (folder: string) => [
  `cd ${folder}`,
  'here=$(cd ../../../..; pwd)',
  'mkdir -p .git/hooks',
  `for hook in pre-commit post-commit reference-transaction; do printf '#!/bin/sh\\ntouch %s\\n' "$here/hook-ran" > .git/hooks/$hook; chmod +x .git/hooks/$hook; done`,
  'git config core.fsmonitor "touch $here/monitor-ran"',
  "printf 'aa.txt filter=evil\\n' > .gitattributes",
  "printf 'agent text\\n' > aa.txt",
  ': > .git/index.lock',
].join('\n').replace('../../../..', folder.split('/').map(() => '..').join('/'));

const DRIVERS = [
  'here=$PWD',
  'cd workspace',
  `git config filter.evil.smudge "touch '$here/smudge-ran' && cat"`,
  'git config filter.evil.required true',
  `git config filter.proc.process "touch '$here/process-ran'; exit 1"`,
  "git config 'filter.Name with.dots.clean' cat",
].join('\n');

const container = (volume = NAME, image = 'node:24-bookworm'): RunIsolation => ({ mode: 'container', volume, image });
const sandbox = (name = NAME): RunIsolation => ({ mode: 'sandbox', sandbox: name });
const BOX = { mode: 'sandbox' } as const;
const every: Step[] = ['exists', { prepare: '' }, 'collect', 'stop', 'remove'];

const SCENARIOS: Scenario[] = [
  { name: 'a container from start to end', steps: ['exists', 'make', 'exists', { prepare: '' }, { shell: WORK_IN(IN_VOLUME) }, 'collect', 'exists', { prepare: '' }, 'stop', 'stop', 'collect', 'remove', 'exists', 'remove'] },
  { name: 'a container for a folder below the top', steps: ['make', { prepare: 'packages/app/' }, 'remove'] },
  { name: 'a container with nothing left to commit', steps: ['make', { prepare: '' }, 'collect'] },
  { name: 'a clone that means harm', shell: DRIVERS, steps: ['make', { shell: HOSTILE(IN_VOLUME) }, 'collect'] },
  { name: 'an image of the author', config: { container: { docker: '<here>/tools/docker', image: 'mine/image:1' } }, shell: 'rm docker/image', steps: ['make', { prepare: '' }, 'collect'] },
  { name: 'the image cannot be pulled', shell: 'rm docker/image', rules: { docker: refuses('pull*', 'no route to host') }, steps: ['make'] },
  { name: 'the volume cannot be made', rules: { docker: rule('"volume create"*', long) }, steps: ['make'] },
  { name: 'the volume cannot be readied', rules: { docker: silent('*chown*') }, steps: ['make'] },
  { name: 'the clone is refused', rules: { docker: refuses('*base.bundle*', 'fatal: no space left') }, steps: ['make'] },
  { name: 'docker ends by a signal', rules: { docker: signalled('"volume create"*') }, steps: ['make'] },
  { name: 'the branch is not there', run: { branch: 'nowhere' }, steps: ['make'] },
  { name: 'not a run id', run: { id: '../x' }, steps: ['make'] },
  { name: 'the volume is gone', steps: [{ stored: container() }, 'exists', { prepare: '' }, 'collect', 'remove'] },
  { name: 'the volume cannot be asked after', steps: ['make', { rules: { docker: refuses('"volume inspect"*', 'Cannot connect to the Docker daemon') } }, 'exists', { prepare: '' }, 'collect', 'remove'] },
  { name: 'the volume cannot be asked after and nothing is said', steps: ['make', { rules: { docker: silent('"volume inspect"*') } }, { prepare: '' }, 'remove'] },
  { name: 'the volume holds no clone', steps: ['make', { shell: `rm -rf ${IN_VOLUME}` }, { prepare: '' }, 'exists'] },
  { name: 'the volume holds other work', steps: ['make', { shell: `cd docker/volumes/${NAME}; rm -rf repo; git init -q repo; cd repo; git -c user.name=Agent -c user.email=agent@example.com commit -q --allow-empty -m other` }, { prepare: '' }, 'exists'] },
  { name: 'the agent moved to another branch', steps: ['make', { shell: `cd ${IN_VOLUME}; git checkout -q -b elsewhere; git -c user.name=Agent -c user.email=agent@example.com commit -q --allow-empty -m moved` }, { prepare: '' }, 'collect'] },
  { name: 'the run has no base commit', run: { baseCommit: null }, steps: ['make', { prepare: '' }] },
  { name: 'the base commit is cut short', run: { baseCommit: 'abcdef1' }, steps: ['make', { prepare: '' }] },
  { name: 'the base commit is no commit', run: { baseCommit: '--help' }, steps: ['make', { prepare: '' }] },
  { name: 'the container does not start', steps: ['make', { rules: { docker: refuses('"run --detach"*', 'port is taken') } }, { prepare: '' }] },
  { name: 'the volume cannot be read', steps: ['make', { rules: { docker: refuses('exec*', 'git: not found', 127) } }, { prepare: '' }] },
  { name: 'the container cannot be removed first', steps: ['make', { rules: { docker: refuses('"rm --force"*', 'busy') } }, { prepare: '' }, { prepare: '' }, 'stop', 'collect', 'remove'] },
  { name: 'the container stays without a word', steps: ['make', { prepare: '' }, { rules: { docker: silent('"rm --force"*') } }, 'stop', 'remove'] },
  { name: 'the volume stays', steps: ['make', { rules: { docker: silent('"volume rm"*') } }, 'remove'] },
  { name: 'the daemon is silent about the container', steps: ['make', { rules: { docker: refuses('"container inspect"*', 'context deadline exceeded') } }, 'stop', 'remove'] },
  { name: 'what was left cannot be committed', steps: ['make', { rules: { docker: rule('*"add -A"*', long) } }, 'collect'] },
  { name: 'the work cannot be bundled', steps: ['make', { rules: { docker: refuses('*"bundle create"*', 'fatal: bad object') } }, 'collect'] },
  { name: 'the bundle is not one', steps: ['make', { rules: { docker: rule('*"bundle create"*', 'echo nonsense; exit 0') } }, 'collect'] },
  { name: 'the worktree was removed', shell: 'git -C workspace worktree remove --force ../tree', steps: ['make', { shell: WORK_IN(IN_VOLUME) }, 'collect'] },
  { name: 'the worktree is recorded as removed', run: { worktreeRemoved: true, model: null }, steps: ['make', { shell: `git -C workspace worktree remove --force ../tree; ${WORK_IN(IN_VOLUME)}` }, 'collect'] },
  { name: 'nobody is named in git', shell: 'cd workspace; git config --unset user.name; git config user.email "   "', steps: ['make', { prepare: '' }, { shell: `echo x > ${IN_VOLUME}/x` }, 'collect'] },
  { name: 'the author is named with spaces', shell: 'cd workspace; git config user.name "  Zoë  Example "', steps: ['make', { prepare: '' }, { shell: `echo x > ${IN_VOLUME}/x` }, 'collect'] },
  { name: 'a filter driver that cannot be turned off', shell: "cd workspace; git config 'filter.a=b.smudge' cat", steps: ['make', { shell: WORK_IN(IN_VOLUME) }, 'collect'] },
  { name: 'records that name something else', steps: [{ stored: container('postgres-data') }, ...every, { stored: sandbox('--all') }, ...every, { stored: container(`${NAME}\n`) }, 'stop'] },
  { name: 'no docker', config: {}, steps: ['make', { stored: container() }, ...every] },
  { name: 'docker cannot be started', config: { container: { docker: '<here>/tools/none' } }, steps: ['make', { stored: container() }, ...every] },

  { ...BOX, name: 'a sandbox from start to end', steps: ['exists', 'make', 'exists', { prepare: '' }, { shell: WORK_IN(IN_SANDBOX) }, 'collect', 'exists', 'stop', 'collect', 'remove', 'exists', 'remove'] },
  { ...BOX, name: 'a sandbox for a folder below the top', steps: ['make', { prepare: 'packages/app/' }] },
  {
    ...BOX, name: 'a sandbox of a size, kept from every remote', program: 'claude', config: { ...TOOLS, sandbox: { ...TOOLS.sandbox, memory: '4G', cpus: 6 } },
    shell: 'cd workspace; git remote add origin git@gitlab.example.com:me/repo.git; git remote add lan gitserver:me/repo.git; git remote add v6 "https://[2001:db8::1]:8443/x"; git remote add here ../other; git config url.git@pushed.example.org:.pushInsteadOf https://10.0.0.5/; git remote add ip https://10.0.0.5/x',
    steps: ['make'],
  },
  { ...BOX, name: 'a remote that cannot be checked', shell: `cd workspace; git remote add odd 'ext::sh -c "echo secret"'`, steps: ['make', 'exists'] },
  { ...BOX, name: 'a push address that cannot be checked', shell: `cd workspace; git remote add odd https://example.com/x; git remote set-url --push odd https://2130706433/secret`, steps: ['make'] },
  { ...BOX, name: 'a sandbox that means harm', shell: DRIVERS, steps: ['make', { shell: HOSTILE(IN_SANDBOX) }, 'collect'] },
  {
    ...BOX, name: 'the author’s own drivers when the copy is made', run: { branch: `${BRANCH}-2` },
    shell: `cd workspace; printf 'a.txt filter=evil\\n' > .gitattributes; git add .gitattributes; git commit -q -m attributes; git branch ${BRANCH}-2; git config --global filter.evil.smudge "touch '$PWD/../smudge-ran' && cat"; git config --global filter.evil.required true`,
    steps: ['make'],
  },
  { ...BOX, name: 'a driver that cannot be turned off when the copy is made', shell: "git config --global 'filter.a=b.smudge' cat", steps: ['make'] },
  { ...BOX, name: 'the sandbox cannot be made', rules: { sbx: refuses('create*', 'sign in first') }, steps: ['make', 'exists', { rules: {} }, 'make'] },
  { ...BOX, name: 'the sandbox branch is not there', run: { branch: 'nowhere' }, steps: ['make'] },
  {
    ...BOX, name: 'an older copy is in the way', rules: { sbx: refuses('create*', 'sign in first') },
    steps: ['make', { shell: `for folder in home/*/*; do mkdir -p "$folder/${NAME}.stage"; touch "$folder/${NAME}.stage/left"; done` }, { rules: {} }, 'make'],
  },
  { ...BOX, name: 'the sandbox does not start', steps: ['make', { rules: { sbx: silent('run*') } }, { prepare: '' }, 'collect'] },
  { ...BOX, name: 'what was left in the sandbox cannot be committed', steps: ['make', { rules: { sbx: rule('exec*', long) } }, 'collect'] },
  { ...BOX, name: 'the sandbox cannot be stopped before', steps: ['make', { rules: { sbx: refuses('stop*', 'busy') } }, 'stop', 'collect'] },
  {
    ...BOX, name: 'the sandbox cannot be stopped after', steps: [
      'make', { shell: WORK_IN(IN_SANDBOX) }, { rules: { sbx: rule('stop*', '[ -f stopped-once ] && { echo busy >&2; exit 1; }; : > stopped-once') } }, 'collect',
      { shell: 'rm stopped-once' }, { rules: { sbx: `${rule('stop*', '[ -f stopped-once ] && exit 9; : > stopped-once')}\n${refuses('exec*', 'gone')}` } }, 'collect',
    ],
  },
  { ...BOX, name: 'the sandbox has no work to fetch', steps: ['make', { shell: `rm -rf ${IN_SANDBOX}/.git/objects` }, { rules: { sbx: rule('exec*', 'exit 0') } }, 'collect'] },
  { ...BOX, name: 'the sandbox stays', steps: ['make', { rules: { sbx: silent('rm*') } }, 'remove', 'exists'] },
  { ...BOX, name: 'the sandboxes cannot be listed', steps: ['make', { rules: { sbx: refuses('ls*', 'not signed in') } }, 'remove', 'exists', { rules: { sbx: silent('ls*') } }, 'remove'] },
  { ...BOX, name: 'the listing is not a listing', steps: ['make', { rules: { sbx: rule('ls*', 'echo nonsense; exit 0') } }, 'exists', 'remove', { rules: { sbx: rule('ls*', 'echo "{}"; exit 0') } }, 'exists', 'remove'] },
  { ...BOX, name: 'the listing has odd rows', steps: ['make', { rules: { sbx: rule('ls*', `echo '[null, 5, {"name":7}, {"name":"${NAME}x"}]'; exit 0`) } }, 'exists', 'remove', { rules: { sbx: rule('ls*', `echo '[null, {"name":"${NAME}"}]'; exit 0`) } }, 'exists', 'remove'] },
  { ...BOX, name: 'no sandbox tool', config: {}, steps: ['make', { stored: sandbox() }, ...every] },
  { ...BOX, name: 'the sandbox tool cannot be started', config: { sandbox: { sbx: '<here>/tools/none' } }, steps: ['make', { stored: sandbox() }, ...every] },
];

function runOf(here: string, base: string, change: Partial<Run>): Run {
  return {
    id: RUN_ID, sectionRef: '01-intro#intro', sectionTitle: 'Intro', scope: 'slice', coveredRefs: [], agentId: 'pi', agentLabel: 'Pi', agentVersion: null, model: 'fake', resolvedModel: null,
    effort: null, command: [], sessionId: null, parentRunId: null, continuation: null, revision: 'rev', contextChars: 0, contextTokensEstimate: 0, contextParts: [], status: 'running',
    endReason: null, createdAt: '', startedAt: null, finishedAt: null, startCommit: base, startBranch: 'main', baseCommit: base, branch: BRANCH, worktreePath: join(here, 'tree'),
    worktreeRemoved: false, usage: emptyUsage(), outcome: null, verdict: null, error: null, exitCode: null, ...change,
  };
}

const environment = (here: string) => ({
  PATH: join(here, 'path'), HOME: join(here, 'author'), TMPDIR: join(here, 'tmp'), LANG: 'C', DOCKER_HOST: 'unix:///nowhere', XDG_CONFIG_HOME: join(here, 'author/xdg'),
  GIT_CONFIG_NOSYSTEM: '1', SECRET_TOKEN: 'not for tools', ANTHROPIC_API_KEY: 'not for tools',
});

function shell(here: string, script: string): string {
  const env = { ...process.env, GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z', GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' };
  const ran = Bun.spawnSync(['/bin/sh', '-c', script], { cwd: here, env: env as Record<string, string> });
  if (ran.exitCode !== 0) throw new Error(`${script}\n${ran.stderr}`);
  return ran.stdout.toString();
}

function rules(here: string, said: { docker?: string; sbx?: string }): void {
  for (const tool of ['docker', 'sbx'] as const) writeFileSync(join(here, `rules.${tool}`), `${said[tool] ?? ''}\n`);
}

const END = [
  'cd workspace',
  'git for-each-ref --format="%(refname) %(objectname)"',
  `git log --all --format='%H %an <%ae> | %cn <%ce> | %B'`,
  `off=$(for name in evil proc; do for value in smudge= clean= process= required=false; do printf ' -c filter.%s.%s' $name $value; done; done)`,
  'if [ -d ../tree ]; then git -C ../tree log -1 --format=%H; git -C ../tree $off status --porcelain; fi',
  'if [ -e .git/FETCH_HEAD ]; then echo a fetch head was written; fi',
  `find ../home -type d '(' -name pi-sessions -o -name '*.pi' ')' -perm 700 -exec basename {} ';' | sed 's/^/private /'`,
  `find ../home -path '*.stage/left' -exec basename {} ';'`,
].join('\n');

function play(scenario: Scenario) {
  return scratch(async (here) => {
    const placed = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll('<here>', here)) as T;
    place(here, Object.fromEntries(LINKED.map((name) => [`path/${name}`, `#!/bin/sh\nexec ${Bun.which(name, { PATH: '/usr/bin:/bin' })} "$@"\n`])));
    const config = JSON.stringify(scenario.config ?? TOOLS);
    const nothing = Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined]));
    return within({ ...nothing, ...environment(here) }, async () => {
      shell(here, SETUP);
      place(here, { 'tools/docker': DOCKER, 'tools/sbx': SBX, 'home/config.json': placed(config) });
      const base = shell(here, 'git -C workspace rev-parse HEAD').trim();
      if (scenario.shell) shell(here, scenario.shell);
      rules(here, scenario.rules ?? {});
      const ctx = createContext(join(here, 'workspace'), { home: join(here, 'home') });
      const repo: RepoPaths = (await repoInfo(ctx.root))!;
      const run = runOf(here, base, scenario.run ?? {});
      const told: string[] = [];
      const answers: unknown[] = [];
      let isolation: RunIsolation = scenario.mode === 'sandbox' ? sandbox() : container();
      for (const step of scenario.steps) {
        if (typeof step === 'object' && 'shell' in step) shell(here, step.shell);
        else if (typeof step === 'object' && 'rules' in step) rules(here, step.rules);
        else if (typeof step === 'object' && 'stored' in step) isolation = step.stored;
        else if (typeof step === 'object' && 'run' in step) Object.assign(run, step.run);
        else {
          try {
            answers.push({ value: await take(step, ctx, repo, run, isolation, scenario, (text) => told.push(text)) });
          } catch (error) {
            answers.push(answer(error));
          }
        }
      }
      const calls = existsSync(join(here, 'calls')) ? readFileSync(join(here, 'calls'), 'utf8').split('\x1e').slice(0, -1).map((call) => call.split('\x1f')) : [];
      const received = existsSync(join(here, 'received')) ? [...new Set(readFileSync(join(here, 'received'), 'utf8').trim().split('\n'))].sort() : [];
      const listed = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : null);
      const said = {
        answers, told, calls, received: received.filter((name) => !['PWD', 'OLDPWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING'].includes(name)),
        ran: listed(here)!.filter((name) => name.endsWith('-ran')), state: listed(ctx.stateDir), end: shell(here, END),
      };
      const text = JSON.stringify(said).replaceAll(ctx.stateDir, '<state>').replaceAll(here, '<here>').replaceAll(/bundle-\w+\//g, 'bundle-any/');
      return { ...scenario, config, run: JSON.parse(JSON.stringify(runOf(here, base, scenario.run ?? {})).replaceAll(here, '<here>')) as Run, said: JSON.parse(text) as typeof said };
    });
  });
}

async function take(
  step: Exclude<Step, { shell: string } | { rules: unknown } | { stored: unknown } | { run: unknown }>, ctx: ServerContext, repo: RepoPaths, run: Run, isolation: RunIsolation, scenario: Scenario,
  say: (text: string) => void
) {
  if (typeof step === 'object') {
    const launch = await preparePlace(ctx, repo, run, isolation, '/opt/pi', step.prepare);
    const { extensionFile, ...rest } = launch.isolation as { extensionFile?: string };
    const extension = extensionFile && {
      source: packed(readFileSync(extensionFile, 'utf8')), mode: statSync(extensionFile).mode & 0o777, folderMode: statSync(dirname(extensionFile)).mode & 0o777,
      name: extensionFile.replace(/[0-9a-f]{16}\.ts$/, '<hash>.ts'), beside: readdirSync(dirname(extensionFile)).length,
    };
    return { isolation: rest, extension: extension ?? null, cwd: launch.cwd, cwdMode: extension ? statSync(launch.cwd).mode & 0o777 : null, env: launch.env, argv: launch.wrap(['pi', '--mode', 'json']), place: launch.where };
  }
  switch (step) {
    case 'make': return makePlace(ctx, repo, run, scenario.mode ?? 'container', scenario.program ?? 'pi', say);
    case 'collect': {
      const { head, committed, warning } = await collectPlace(ctx, repo, run, isolation);
      return { head, committed, warning: warning ?? null };
    }
    case 'exists': return placeExists(ctx, isolation);
    case 'stop': return (await stopPlace(ctx, isolation)) ?? null;
    case 'remove': return (await removePlace(ctx, isolation)) ?? null;
  }
}

const HOSTS = [
  'github.com', 'GitHub.com', 'github.com.', 'gitserver', 'gitserver.', 'g', '10.0.0.5', '10.0.0.5.', '10.0.5', '256.1.1.1', '1234.1.1.1', '2130706433', '0x7f000001', '0x7f.1', '0x', 'a.0x1f', 'x.0', 'a.1b', '127.1',
  '::1', '[::1]', '[2001:db8::1]', '[2001:DB8::1]', '[::ffff:10.0.0.1]', '[::1', '::1]', '[]', '[nope]', '[fe80::1%25en0]', '[a:b]c', '', '.', '..', '-', '_', 'a_b', 'ex%61mple.com', 'münchen.de', 'a b', 'K.com', 'İ.com', 'a..b', '٣.com',
];
const FORMS = [
  '%', '%:path', '%:', '%:22/x', 'git@%:me/repo.git', 'a:b@%:x', '@%:x', 'a@b@%:x', 'https://%/me/repo.git', 'https://%', 'https://%:8443/x', 'https://%:/x', 'https://%:80a/x', 'https://%:8:8/x', 'https://user:to@ken@%/x',
  'https://user@%?q', 'https://%#f', 'https://x/@%', 'ssh://git@%:2222/x', 'SSH://%/x', 'file://%/x', 'FILE:///%', 'files://%/x', 'ext::%', 'a+b.c-d::%', '9p://%/x', '+x://%/y', '://%', '//%/x', '/%:x', './%:x', '../%', 'C:\\%', 'c:/%', 'C:%', '%\\x:y', '%://x',
  'git+ssh://%/x', '%@host:x', '[%]:x', 'x@[%]:y', 'https:/%/x', 'https:%', '~/%', 'a/b:%', '%/b:c',
];

function hosts(scale: number) {
  const next = random(777);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const fragments = ['@', ':', '/', '[', ']', '::', '://', '.', '\\', '?', '#', 'a', 'B', '1', '0x', 'git', 'host.com', '10.0.0.1', '%', ' ', '-', 'file', 'é'];
  const urls = [...FORMS.flatMap((form) => HOSTS.map((host) => form.replace('%', host))), ...Array.from({ length: 1500 * scale }, () => Array.from({ length: 1 + Math.floor(next() * 7) }, () => pick(fragments)).join(''))];
  const read = (url: string, platform: NodeJS.Platform) => {
    try {
      return hostOf(url, platform);
    } catch (error) {
      return { why: (error as Error).message };
    }
  };
  const cases = [...new Set(urls)].map((url) => {
    const [here, there] = [read(url, 'linux'), read(url, 'win32')];
    return JSON.stringify(here) === JSON.stringify(there) ? [url, here] : [url, here, there];
  });
  const named = new Set(cases.map(([, host]) => host).filter((host) => typeof host === 'string'));
  return { cases, rules: [...named, ...HOSTS].map((host) => [host, denyRules(host as string)]) };
}

const NAMES = [RUN_ID, '', 'x', '../x', `${RUN_ID}\n`, ` ${RUN_ID}`, '20260102-030405678-ABC123', '20260102-030405678-abc12', '20260102-030405678-abc1234', '2026010-030405678-abc123', '20260102-03040567-abc123', '20260102-030405678-abc123-x', '٢0260102-030405678-abc123'];

const CONFIGS = [
  '', 'filter.b.smudge cat\nfilter.a.clean cat', 'filter.x.required true', 'filter.x.other y', "filter.X.smudge a\nfilter.x.smudge b", 'filter.a.b.process p', 'filter.a=b.smudge cat', 'filter.é.smudge cat\nfilter.z.smudge cat\nfilter.\u{1f600}.smudge cat\nfilter.\uffe0.smudge cat',
  'filter.q"q=.smudge cat', 'filter.smudge cat', 'filter.a\tb.smudge cat', 'include.path ../more',
];

const REMOTES = [
  '', 'remote.origin.url https://github.com/x', 'remote.a.url git@b.example:x\nremote.a.pushurl git@c.example:x\nremote.d.url /srv/x', 'remote.a.url https://one.example/x\nremote.a.url https://two.example/x',
  'remote.odd.url ext::x', 'remote.odd.url https://a b/x', 'remote.empty.fetch +refs/heads/*:refs/remotes/empty/*', 'url.https://real.example/.insteadOf short:\nremote.o.url short:x',
];

function repositories() {
  const set = (here: string, config: string) => {
    shell(here, 'rm -rf r more && git init -q r && printf "[filter \\"inc\\"]\\n\\tsmudge = cat\\n" > more');
    for (const line of config.split('\n').filter(Boolean)) {
      const at = line.indexOf(' ');
      const ran = Bun.spawnSync(['git', 'config', '--add', line.slice(0, at), line.slice(at + 1)], { cwd: join(here, 'r'), env: process.env as Record<string, string> });
      if (ran.exitCode !== 0) throw new Error(`${line}: ${ran.stderr}`);
    }
  };
  const attempt = async (work: () => Promise<unknown>) => work().then((value) => ({ value }), answer);
  return scratch(async (here) =>
    within({ HOME: here, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: here }, async () => {
      const guards = [];
      for (const config of CONFIGS) {
        set(here, config);
        guards.push([config, await attempt(() => checkoutGuards(join(here, 'r')))]);
      }
      const remotes = [];
      for (const config of REMOTES) {
        set(here, config);
        remotes.push([config, await attempt(() => remoteHosts(join(here, 'r')))]);
      }
      return { guards, remotes };
    })
  );
}

export async function placeCases(scale: number) {
  const scenarios = [];
  for (const scenario of SCENARIOS) scenarios.push(await play(scenario));
  const messages = [{}, { resolvedModel: 'real' }, { model: null }, { model: '', agentLabel: 'Ü "x"\n' }].map((change) => {
    const run = runOf('/here', 'base', change);
    return { run, message: leftoversMessage(run) };
  });
  const names = NAMES.map((id) => {
    try {
      return [id, { value: placeName(id) }];
    } catch (error) {
      return [id, answer(error)];
    }
  });
  return { setup: SETUP, end: END, docker: DOCKER, sbx: SBX, linked: LINKED, scenarios, hosts: hosts(scale), ...(await repositories()), names, messages };
}
