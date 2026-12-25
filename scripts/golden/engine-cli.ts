#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const cli = resolve(import.meta.dir, '..', '..', 'server', 'cli.ts');
const out = resolve(import.meta.dir, '..', '..', 'crates', 'sakuban-engine', 'tests', 'golden', 'cli.json');
rmSync('/tmp/sakuban-golden-cli', { recursive: true, force: true });
mkdirSync('/tmp/sakuban-golden-cli', { recursive: true });
const base = realpathSync('/tmp/sakuban-golden-cli');

const INTRO = '---\ntitle: Introduction\npinned: true\n---\n\n# Intro <!-- section:id="intro" -->\n\nThe product in one line.\n\n## Goals <!-- section:id="goals" -->\n\nBuild a feature. See [[02-other#detail]].\n\n### Deep ünï <!-- section:id="deep" -->\n\nDeeper.\n\n## Non-goals\n\nNothing else.\n';
const files: Record<string, string> = {
  'project/spec/01-intro.md': INTRO,
  'project/spec/02-other.md': '# Other <!-- section:id="other" -->\n\nOther chapter.\n\n## Detail <!-- section:id="detail" -->\n\nDetails.\n\n## Goals\n\nIts own.\n',
  'project/spec/part/03-many.md': '# Many\n\n## Alike one\n\n## Alike two\n\n## Alike three\n\n## Alike four\n\n## Alike five\n\n## Alike six\n',
  'project/proposal.md': INTRO.replace('Build a feature.', 'Build two features.'),
  'project/secret.md': '# Secret\n',
  'other/docs/spec/01-a.md': '# A\n',
  'other/sakuban.config.json': '{"specDir":"docs/spec"}',
  'empty/readme.txt': 'x',
  'blank/spec/01-a.md': '',
  'broken/sakuban.config.json': '{"specDir":"../x"}',
  'broken/spec/01-a.md': '# A\n',
};
const links: Record<string, string> = { 'project/spec/04-linked.md': '../secret.md', 'project/spec/out': '../../other' };

interface Case {
  args: string[];
  cwd?: string;
  root?: string;
  input?: string;
}

const P = ['--root', '<base>/project'];
const changed = files['project/proposal.md'];
const cases: Case[] = [
  { args: ['context', ...P] },
  { args: ['context', ...P, '01-intro#goals'] },
  { args: ['context', '01-intro#goals', ...P] },
  { args: ['context', '01-intro#goals', '--chain', ...P] },
  { args: ['context', '--chain', ...P, '01-intro#intro'] },
  { args: ['context', ...P, '02-other#detail', '01-intro#goals'] },
  { args: ['context', ...P, '--unknown', '02-other#detail'] },
  { args: ['context', ...P, '--root', '<base>/other', '02-other#detail'] },
  { args: ['context', ...P, 'intro#goals'] },
  { args: ['context', ...P, 'goals'] },
  { args: ['context', ...P, '02-other#goals'] },
  { args: ['context', ...P, 'part/03-many'] },
  { args: ['context', ...P, 'x#alike-two'] },
  { args: ['context', ...P, 'x#y#alike-two'] },
  { args: ['context', ...P, 'nothing-like-it'] },
  { args: ['context', ...P, '01-intro#missing'] },
  { args: ['context', ...P, ''] },
  { args: ['context', '--root', '<base>/other'] },
  { args: ['context', '--root', '<base>/other/docs/spec'] },
  { args: ['context', '--root', '<base>/empty'] },
  { args: ['context', '--root', '<base>/blank'] },
  { args: ['context', '--root', '<base>/broken'] },
  { args: ['context', '--root', '<base>/nowhere'] },
  { args: ['context', '--root', '<base>/project/proposal.md'] },
  { args: ['context'], cwd: 'other' },
  { args: ['context', '--root'], cwd: 'other' },
  { args: ['context', '--root', ''], cwd: 'other' },
  { args: ['context', '--root', '../other'], cwd: 'project' },
  { args: ['context'], cwd: 'project', root: '<base>/other' },
  { args: ['context'], cwd: 'project/spec', root: '../../other' },
  { args: ['context', '--root', '.'], cwd: 'other', root: '<base>/project' },
  { args: ['context'], cwd: 'other', root: '' },
  { args: ['propose', '01-intro.md', 'proposal.md', '--from', 'agent-z'], cwd: 'project' },
  { args: ['propose', '--from', 'agent-z', '--root', '<base>/project', '01-intro.md', '<base>/project/proposal.md'], cwd: 'other' },
  { args: ['propose', '01-intro.md', ...P], input: changed },
  { args: ['propose', '01-intro.md', '--from', ...P], input: changed },
  { args: ['propose', '01-intro.md', ...P, '--from'], input: changed },
  { args: ['propose', '01-intro.md', '--from', 'a', '--from', 'b', ...P], input: changed },
  { args: ['propose', '01-intro.md'], cwd: 'other', root: '<base>/project', input: changed },
  { args: ['propose', '05-new.md', ...P], input: '# New\n' },
  { args: ['propose', './part\\06-new.md', ...P], input: '\ufeff# New 𠀀\r\n' },
  { args: ['propose', '05-new.md', ...P], input: '' },
  { args: ['propose', '01-intro.md', ...P], input: '' },
  { args: ['propose', '01-intro.md', ...P], input: INTRO },
  { args: ['propose', '../escape.md', ...P], input: '# x\n' },
  { args: ['propose', 'notes.txt', ...P], input: '# x\n' },
  { args: ['propose', '', ...P], input: '# x\n' },
  { args: ['propose', '04-linked.md', ...P], input: '# x\n' },
  { args: ['propose', 'out/docs/spec/01-a.md', ...P], input: '# x\n' },
  { args: ['propose', '01-intro.md', '--from', '  ', ...P], input: changed },
  { args: ['propose', '01-intro.md', '--from', ' x', ...P], input: changed },
  { args: ['propose', '01-intro.md', '--from', 'x'.repeat(121), ...P], input: changed },
  { args: ['propose', '01-intro.md', '--chain', ...P], input: changed },
  { args: ['propose', '--help'], cwd: 'project' },
  { args: ['propose', ...P], input: changed },
  { args: ['propose', 'a.md', 'b.md', 'c.md', ...P], input: changed },
  { args: ['propose', '01-intro.md', 'nowhere.md', ...P] },
  { args: ['propose', '01-intro.md', '<base>/project/spec', ...P] },
  { args: ['propose', '01-intro.md', '--root', '<base>/broken'], input: changed },
  { args: ['propose', '01-intro.md', '--root', '<base>/nowhere'], input: changed },
  { args: ['propose', '01-a.md', '--root', '<base>/empty'], input: '# A\n' },
  { args: ['propose', '05-big.md', ...P], input: 'x'.repeat(2 * 1024 * 1024 + 1) },
];

const here = (text: string) => text.replaceAll('<base>', base);
const there = (text: string) => text.replaceAll(base, '<base>');

function queued(home: string): unknown[] {
  const state = join(home, 'state');
  if (!existsSync(state)) return [];
  const folders = readdirSync(state).map((name) => join(state, name, 'incoming')).filter(existsSync);
  return folders.flatMap((folder) => readdirSync(folder).map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')))).map(({ path, base, proposed, who }) => ({ path, base, proposed, who }));
}

const rows = cases.map(({ args, cwd = '.', root, input = '' }) => {
  rmSync(base, { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  }
  for (const [path, to] of Object.entries(links)) symlinkSync(to, join(base, path));
  const home = join(base, 'home');
  mkdirSync(home);
  const env: Record<string, string | undefined> = { ...process.env, SAKUBAN_HOME: home, SAKUBAN_ROOT: root === undefined ? undefined : here(root) };
  if (root === undefined) delete env.SAKUBAN_ROOT;
  const done = spawnSync(process.execPath, [cli, ...args.map(here)], { cwd: join(base, cwd), input, encoding: 'utf8', env: env as NodeJS.ProcessEnv });
  const big = input.length > 100_000 ? { repeat: [input[0], input.length] } : { input };
  return { args, cwd, root: root ?? null, ...big, status: done.status, stdout: there(done.stdout), stderr: there(done.stderr), queued: queued(home) };
});
rmSync(base, { recursive: true, force: true });
const list = (items: unknown[]) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
writeFileSync(out, `{\n"files": ${JSON.stringify(files)},\n"links": ${JSON.stringify(links)},\n"rows": ${list(rows)}\n}\n`);
