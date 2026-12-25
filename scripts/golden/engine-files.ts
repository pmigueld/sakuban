#!/usr/bin/env bun
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

delete process.env.SAKUBAN_HOME;

const { createContext, loadUserConfig, loadWorkspaceConfig, HttpError } = await import('../../server/context.ts');
const { parseCommitLine } = await import('../../server/git.ts');
const { enqueueIncoming, incomingFolder, listIncoming, readQueue } = await import('../../server/incoming/queue.ts');
const { safeSpecPath } = await import('../../server/workspace.ts');

const out = resolve(import.meta.dir, '..', '..', 'crates', 'sakuban-engine', 'tests', 'golden', 'files.json');
const base = '/tmp/sakuban-golden';
rmSync(base, { recursive: true, force: true });
const home = join(base, 'home');
const root = join(base, 'workspace');
mkdirSync(home, { recursive: true });
mkdirSync(join(root, 'spec'), { recursive: true });

type Outcome<T> = { ok: T } | { status: number | null; error: string };

function attempt<T>(task: () => T): Outcome<T> {
  try {
    return { ok: task() };
  } catch (error) {
    const message = (error as Error).message.replaceAll(base, '<base>').replace(/(is not valid JSON): .*/s, '$1');
    return { status: error instanceof HttpError ? error.status : null, error: message };
  }
}

const paths = [
  '01-intro.md', 'backend\\api/02-runs.MD', 'a/./b.md', 'a//b.md', './x.md', 'a/../b.md', 'a/b/../../c.md', '../x.md', 'a/../../x.md', '/etc/x.md',
  'C:/x.md', 'c:x.md', '1:/x.md', '.hidden.md', 'a/.git/x.md', 'a/..b/x.md', 'notes.txt', 'x.md\0.txt', '', '   ', '\ufeff', '\u0085', 'x.md/', 'a/b.md/',
  'x.Md', '.md', 'a/.md', 'md', 'a/..', '.', '..', '\\\\server\\share\\x.md', 'a\\..\\..\\x.md', 'ünï/çødé.md', ' spaced .md', 'x.md ', 'x.markdown', 'a.md/b.md',
].map((input) => ({ input, ...attempt(() => safeSpecPath(input)) }));

const workspaceConfigs = [
  '{}', '[]', 'null', '3', '"text"', '{ not json', '', '{"specDir":"docs/spec/"}', '{"specDir":"  ./design//  "}', '{"specDir":"docs\\\\spec"}', '{"specDir":"."}',
  '{"specDir":"./"}', '{"specDir":"././a"}', '{"specDir":"../elsewhere"}', '{"specDir":"/etc"}', '{"specDir":"a/../../b"}', '{"specDir":"a//b"}', '{"specDir":"C:/spec"}',
  '{"specDir":""}', '{"specDir":"   "}', '{"specDir":7}', '{"specDir":null}', '{"maxParallelRuns":5}', '{"maxParallelRuns":2.9}', '{"maxParallelRuns":0.5}',
  '{"maxParallelRuns":-1}', '{"maxParallelRuns":"4"}', '{"maxParallelRuns":1}', '{"specDir":"one","specDir":"two"}', '{"specDir":"\u0085x\u0085"}', '{"specDir":"\ufeffx"}',
].map((text) => {
  writeFileSync(join(root, 'sakuban.config.json'), text);
  return { text, ...attempt(() => loadWorkspaceConfig(root)) };
});
rmSync(join(root, 'sakuban.config.json'));

const userInputs: unknown[] = [
  {},
  { runTimeoutMinutes: 12.5, worktreeRoot: '/elsewhere/trees' },
  { runTimeoutMinutes: 0, worktreeRoot: 'relative' },
  { runTimeoutMinutes: '5', worktreeRoot: 9 },
  { container: { image: 'ghcr.io/me/tools:1', docker: '/usr/local/bin/docker' }, sandbox: { memory: '4G', cpus: 4, sbx: '/opt/homebrew/bin/sbx' } },
  { container: { image: '--privileged', docker: 'docker' }, sandbox: { memory: 'lots', cpus: 0.5, sbx: 'sbx' } },
  { container: { image: ' node ', docker: '' }, sandbox: { memory: 'gg', cpus: 65 } },
  { container: { image: 'a\u00a0b' }, sandbox: { memory: '10mm', cpus: 64 } },
  { container: { image: 'a\u0085b' }, sandbox: { memory: 'g', cpus: 1 } },
  { container: [], sandbox: 'x' },
  { container: null, sandbox: { memory: '512m', cpus: '2' } },
  {
    agents: {
      zeta: { label: 'Zeta', command: ['zeta', '--model', '{model}'], prompt: 'arg', parser: 'codex-json', models: ['small', 'large'], isolation: 'container' },
      claude: { permissionMode: 'auto', allowedTools: ['Read'], disallowedTools: [], extraArgs: ['--x'], isolation: 'sandbox' },
      opencode: { autoApprove: false },
      codex: { sandbox: 'read-only' },
      alpha: { command: ['alpha', 3, 'x'], prompt: 'nope', parser: 'nope', isolation: 'vm', label: 7, models: 'one', autoApprove: 'yes' },
    },
  },
  { agents: [] },
  { agents: { a: null, b: 0, c: 'x', d: true } },
  {
    workspaces: {
      '~/code/one': { setup: { command: ['bun', 'install'], timeoutMinutes: 20 }, check: ['bun', 'test'] },
      '/work/../work/two/': { check: { command: ['make'] } },
      '~//three': { setup: ['x'] },
      relative: { setup: ['x'] },
      '~': { setup: ['x'] },
      '/empty': {},
      '/null': { setup: null, check: null },
      '/list': ['x'],
      '/none': null,
      '/quoted "name"\n': { setup: [] },
      '/bad-parts': { setup: ['x', 1], check: ['x', ''] },
      '/breaks': { setup: ['x', 'a\nb'], check: ['x', 'a\0b'] },
      '/option': { setup: ['-x'], check: 'make' },
      '/minutes': { setup: { command: ['x'], timeoutMinutes: 0 }, check: { command: ['x'], timeoutMinutes: 35791 } },
      '/more-minutes': { setup: { command: ['x'], timeoutMinutes: 35792 }, check: { command: ['x'], timeoutMinutes: null } },
      '/nothing': { setup: { timeoutMinutes: 3 }, check: {} },
      '/no': { setup: false, check: 0 },
    },
  },
  { workspaces: { '/same': { setup: ['first'] }, '/other': { setup: ['other'] }, '/same/': { setup: ['second'] } } },
  { workspaces: ['/x'] },
];

const userConfigs = ['[]', 'null', '{ not json', ...userInputs.map((input) => JSON.stringify(input))].map((text) => {
  writeFileSync(join(home, 'config.json'), text);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (line: string) => warnings.push(line.replace('[sakuban] config.json: ', ''));
  const outcome = attempt(() => {
    const config = loadUserConfig(home);
    const agents = Object.entries(config.agents).filter(([, value]) => value !== null && typeof value === 'object');
    const workspaces = Object.entries(config.workspaces).map(([folder, scripts]) => [folder.replace(homedir(), '/home/author'), scripts]);
    return { ...config, agents, workspaces };
  });
  console.warn = warn;
  return { text, warnings, ...outcome };
});
rmSync(join(home, 'config.json'));

const slugs = ['workspace', 'Two Words', '日本語 と spec', '...', 'a__b--c', '(x)', 'ünï'].map((name) => {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  const ctx = createContext(folder, { home });
  return { root: folder, slug: ctx.stateDir.slice(join(home, 'state').length + 1) };
});

const sha = 'a'.repeat(40);
const commitLines = [
  `${sha}\x1faaaaaaa\x1fAuthor\x1f2026-01-02T03:04:05+08:00\x1fSubject`,
  `${sha}\x1faaaaaaa\x1f\x1f2026-01-02T03:04:05Z\x1fSubject with \x1f inside`,
  `${sha}\x1faaaaaaa\x1fAuthor\x1f2026-01-02T03:04:05Z\x1f`,
  '', 'not a commit', `${'A'.repeat(40)}\x1fx\x1fx\x1fx\x1fx`, 'abcdef\x1fx\x1fx\x1fx\x1fx', `${'b'.repeat(65)}\x1fx\x1fx\x1fx\x1fx`,
].map((line) => ({ line, commit: parseCommitLine(line) }));

const ctx = createContext(root, { home });
const drafts = [
  { path: '01-intro.md', base: '# A\n', proposed: '# B\n', who: 'agent-x' },
  { path: '01-intro.md', base: '# A\n', proposed: null, who: 'agent "x" ünï' },
  { path: 'part/02-new.MD', base: null, proposed: '# New\n\t"quoted" \\ \u2028 \u0007 𠀀\n', who: 'x' },
  { path: '01-intro.md', base: '# A\n', proposed: '# A\n', who: 'agent-x' },
  { path: '01-intro.md', base: null, proposed: null, who: 'agent-x' },
  ...['../x.md', 'a/../../x.md', '/etc/x.md', '.hidden.md', 'a/.git/x.md', 'notes.txt', 'a\\b.md', '', 'C:/x.md', 'a//b.md', 'x\0.md', './x.md', 'a/', `${'a'.repeat(4094)}.md`, `${'a'.repeat(4093)}.md`].map(
    (path) => ({ path, base: null, proposed: '# x\n', who: 'agent-x' })
  ),
  ...['', ' x', 'x ', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(120), 'x'.repeat(121), '𠀀'.repeat(60), '𠀀'.repeat(61), '\ufeffx'].map((who) => ({
    path: '01-intro.md', base: null, proposed: '# x\n', who,
  })),
].map((draft) => {
  const outcome = attempt(() => {
    const entry = enqueueIncoming(ctx, draft);
    const file = join(incomingFolder(ctx), `${entry.id}.json`);
    const text = readFileSync(file, 'utf8');
    rmSync(file);
    return text.replace(entry.id, '<id>').replace(entry.when, '<when>');
  });
  return { draft, ...outcome };
});

const when = '2026-01-02T03:04:05.678Z';
const good = { id: 'other', path: '01-intro.md', base: '# A\n', proposed: '# B\n', who: 'agent-x', when };
const files: Record<string, string> = {
  'one.json': JSON.stringify(good),
  'earlier.json': JSON.stringify({ ...good, when: '2025-01-02T03:04:05.678Z' }),
  'two_2-x.json': JSON.stringify({ ...good, extra: true }),
  'removal.json': JSON.stringify({ ...good, proposed: null }),
  'creation.json': JSON.stringify({ ...good, base: null }),
  'neither.json': JSON.stringify({ ...good, base: null, proposed: null }),
  'missing-base.json': JSON.stringify({ ...good, base: undefined }),
  'number.json': JSON.stringify({ ...good, proposed: 3 }),
  'path.json': JSON.stringify({ ...good, path: '../x.md' }),
  'who.json': JSON.stringify({ ...good, who: ' x' }),
  'when.json': JSON.stringify({ ...good, when: 'yesterday' }),
  'list.json': '[]',
  'broken.json': '{ not json',
  'empty.json': '',
  'bad id.json': JSON.stringify(good),
  'note.txt': JSON.stringify(good),
  '.json': JSON.stringify(good),
  [`${'l'.repeat(81)}.json`]: JSON.stringify(good),
  'big.json': JSON.stringify({ ...good, proposed: '€'.repeat(700_000) }),
};
mkdirSync(incomingFolder(ctx), { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(incomingFolder(ctx), name), text);
const queue = {
  files: Object.entries(files).filter(([name]) => name !== 'big.json').map(([name, text]) => ({ name, text })),
  entries: readQueue(ctx),
};

const decisionInputs = [
  '{}', '[]', '{ not json',
  JSON.stringify({ one: { beyond: 'accepted', a: 'declined', b: 'maybe', '': 'accepted', ['k'.repeat(1000)]: 'accepted', ['k'.repeat(1001)]: 'accepted' }, 'bad id': { a: 'accepted' }, earlier: [], removal: null, creation: { a: 3 }, gone: { a: 'accepted' } }),
];
const decisions = [];
for (const text of decisionInputs) {
  const file = join(ctx.stateDir, 'incoming-decisions.json');
  writeFileSync(file, text);
  const listing = await listIncoming(ctx, () => '# Something else\n');
  decisions.push({ text, decisions: listing.decisions, after: readFileSync(file, 'utf8') });
}
if (readdirSync(incomingFolder(ctx)).length === 0) throw new Error('the queue was emptied while its decisions were read');

rmSync(base, { recursive: true, force: true });
mkdirSync(join(out, '..'), { recursive: true });
const parts = { paths, workspaceConfigs, userConfigs, slugs, commitLines, drafts, queue: [queue], decisions };
const fields = Object.entries(parts).map(([key, rows]) => `${JSON.stringify(key)}: [\n${rows.map((row: unknown) => JSON.stringify(row)).join(',\n')}\n]`);
writeFileSync(out, `{\n${fields.join(',\n')}\n}\n`);
console.log(Object.entries(parts).map(([key, rows]) => `${rows.length} ${key}`).join(', '));
