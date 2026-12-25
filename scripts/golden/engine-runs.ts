#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildWorkspace, compileContext, contextDrift, hashText } from '../../src/core';
import type { CompiledContext, Run, RunEndReason, RunStatus } from '../../src/core/types';
import { branchNameFor, parseDiffBundle } from '../../server/runs/engine';
import { buildContinuationNote, buildResumeNote, contextBlocks, unfinishedReason } from '../../server/runs/continuation';
import { recordProblem } from '../../server/runs/store';

const root = resolve(import.meta.dir, '..', '..');
const out = join(root, 'crates', 'sakuban-engine', 'tests', 'golden', 'runs.json');
const seen = process.argv[2];

const RUN = '20261225-151717471-0m1eay';
const OTHER = '20261225-151717471-1zzzzz';
const HOME = '/home/author/.sakuban/worktrees/ws-0c7d3efe';

const branchNames = ['sakuban/', 'sakuban-runs/', 'sakuban-run-'].flatMap((namespace, index) =>
  (index === 0
    ? [
        'goals',
        'Run Lifecycle',
        'café-déjà',
        'éa',
        'Ünïcode--x',
        '..hidden..name..',
        'a..b...c',
        'release.lock',
        'release.lock.lock',
        '.lock',
        '--',
        '',
        '実行',
        'Привет мир',
        'mixed 実行 name',
        'a_b.c-d',
        'x'.repeat(60),
        `${'y'.repeat(39)}-tail`,
        `${'z'.repeat(38)}.-tail`,
        'İstanbul',
        'smørrebrød',
        'two  spaces\tand tab',
        '日本-語',
        'a/b\\c:d',
      ]
    : ['goals', 'a..b']
  ).map((section) => ({ namespace, section, name: branchNameFor(namespace, section, RUN) }))
);

const good = {
  id: RUN,
  sectionRef: '01-intro#goals',
  createdAt: '2026-12-25T15:17:17.471Z',
  agentId: 'fake',
  status: 'succeeded',
  coveredRefs: ['01-intro#goals'],
  contextParts: [],
  parentRunId: null,
  startCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(64),
  branch: `sakuban/goals-${RUN}`,
  worktreePath: `${HOME}/${RUN}`,
};
const recordChanges: Array<Record<string, unknown>> = [
  {},
  { status: 'odd' },
  { sectionRef: 7 },
  { createdAt: null },
  { agentId: undefined },
  { coveredRefs: 'all' },
  { contextParts: null },
  { parentRunId: 'x' },
  { parentRunId: 7 },
  { parentRunId: OTHER },
  { parentRunId: OTHER, branch: `sakuban/goals-${OTHER}`, worktreePath: `${HOME}/${OTHER}` },
  { parentRunId: OTHER, branch: `sakuban/goals-${OTHER}` },
  { parentRunId: OTHER, branch: null, worktreePath: `${HOME}/${OTHER}` },
  { baseCommit: 'main' },
  { baseCommit: null, startCommit: null },
  { startCommit: 'A'.repeat(40) },
  { startCommit: 'a'.repeat(39) },
  { startCommit: 'a'.repeat(65) },
  { startCommit: `${'a'.repeat(40)}\n` },
  { startCommit: '--output=/tmp/x' },
  { branch: 'main' },
  { branch: null },
  { branch: `sakuban/goals-${OTHER}` },
  { branch: `sakuban-runs/goals-${RUN}` },
  { branch: `sakuban-run-goals-${RUN}` },
  { branch: `sakuban-runs-goals-${RUN}` },
  { branch: `sakuban/-${RUN}` },
  { branch: `sakuban/--${RUN}` },
  { branch: `sakuban/Goals-${RUN}` },
  { branch: `sakuban/a/b-${RUN}` },
  { branch: `sakuban/goals-${RUN}\n` },
  { branch: `sakuban/goals-${RUN}/more` },
  { branch: 9 },
  { worktreePath: null },
  { worktreePath: '/' },
  { worktreePath: '/etc' },
  { worktreePath: `${HOME}/${OTHER}` },
  { worktreePath: `${HOME}/${RUN}/` },
  { worktreePath: `${HOME}/../${RUN}` },
  { worktreePath: `/elsewhere/${RUN}` },
  { worktreePath: RUN },
  { worktreePath: 5 },
  { parentRunId: undefined },
  { startCommit: undefined },
  { baseCommit: undefined },
  { branch: undefined },
  { worktreePath: undefined },
];
const records = recordChanges.map((change) => ({ change: JSON.parse(JSON.stringify(change)), dropped: Object.keys(change).filter((key) => change[key] === undefined), problem: recordProblem({ ...good, ...change } as unknown as Run, HOME) }));

const statuses: RunStatus[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
const reasons: Array<RunEndReason | null> = [
  null,
  'completed',
  'agent-error',
  'usage-limit',
  'sign-in',
  'provider-error',
  'setup-failed',
  'cancelled',
  'timeout',
  'interrupted',
  'spawn-failed',
  'bring-out-failed',
];
const errors = [null, '', '  \n\t ', 'exit 3', ' two\n\nlines\u00a0 and\ufeffmore ', 'x'.repeat(300), 'x'.repeat(301), `${'x'.repeat(299)}😀 cut in half`, '策'.repeat(400)];
const unfinished = statuses.flatMap((status) =>
  reasons.flatMap((endReason) =>
    (endReason === 'agent-error' ? errors : ['some error']).map((error) => {
      const reason = unfinishedReason({ status, endReason, error });
      return { status, endReason, error, reason: reason === null ? null : Buffer.from(reason, 'utf8').toString('utf8') };
    })
  )
);

function randomOf(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  return { below, pick: <T>(items: readonly T[]): T => items[below(items.length)] };
}

const LINES = [
  'one',
  'two',
  'three',
  '',
  '',
  '```',
  '````js',
  'a `b` c',
  '<section ref="a#b" title="A &amp; B &quot;c&quot; &lt;d&gt;">',
  '</section>',
  '<section-2 ref="a#c" title="Second">',
  '</section-2>',
  '<section ref="a#d">',
  '<chapter key="02-other" title="Other">',
  '</chapter>',
  '<preamble chapter="01-intro" title="Intro">',
  '</preamble>',
  '<target ref="01-intro#goals" title="Goals">',
  '</target>',
  '<target-3 title="No ref">',
  '</target-3>',
  '<pinned>',
  '</pinned>',
  '<lineage>',
  '</lineage>',
  '<references-2>',
  '</references-2>',
  '<brief>',
  '</brief>',
  '<outline-1>',
  '</outline-1>',
  '<section xref="no" ref="yes#it" title="x">',
  '<sections ref="a#b">',
  '<section  ref="double#space">',
  'carriage\r',
  '\\ No newline',
];
const random = randomOf(7);
const text = (longest: number) => Array.from({ length: random.below(longest) }, () => random.pick(LINES)).join('\n');
const blocks = Array.from({ length: 300 }, () => {
  const source = text(30);
  return { source, blocks: contextBlocks(source) };
});

const compiled = (targetRef: string, body: string): CompiledContext => ({
  targetRef,
  scope: 'slice',
  revision: hashText(body),
  text: body,
  chars: body.length,
  tokensEstimate: Math.ceil(body.length / 4),
  parts: [],
  includedRefs: [],
  coveredRefs: [targetRef],
});
const wrap = (lineage: string, target: string) =>
  `<brief>\nskip\n</brief>\n<lineage>\n<section ref="a#one" title="One">\n${lineage}\n</section>\n</lineage>\n<target ref="a#t" title="T">\n${target}\n</target>`;
const notes: Array<Record<string, unknown>> = [];
const note = (before: string, now: CompiledContext, drift: { target: boolean; context: string[] }, reason: string | null) =>
  notes.push({ before, now, drift, unfinished: reason, note: buildContinuationNote({ parentRunId: RUN, before, now, drift, unfinished: reason }) });
for (let round = 0; round < 250; round++) {
  const before = random.below(4) === 0 ? text(40) : wrap(text(12), text(25));
  const lines = before.split('\n');
  for (let edits = random.below(5); edits > 0; edits--) lines.splice(random.below(lines.length + 1), random.below(3), ...text(4).split('\n'));
  const drift = { target: random.below(2) === 0, context: random.pick([[], ['a#one'], ['a#one', 'b#two', 'a#one']]) };
  note(before, compiled('a#t', lines.join('\n')), drift, random.pick([null, 'the author stopped it']));
}

const chapters = readdirSync(join(root, 'spec'))
  .filter((name) => name.endsWith('.md'))
  .sort()
  .map((path) => ({ path, content: readFileSync(join(root, 'spec', path), 'utf8') }));
const file = (path: string, content: string) => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const before = buildWorkspace(chapters.map(({ path, content }) => file(path, content)));
const after = buildWorkspace(
  chapters.map(({ path, content }) => file(path, content.split('\n').map((line, at) => (at % 23 === 11 && /^[A-Z][a-z]/.test(line) ? `${line} Changed.` : line)).join('\n')))
);
const real = ['03-execution#lifecycle', '03-execution#isolation'].flatMap((ref) => {
  const [then, now] = [compileContext(before, ref, 'slice'), compileContext(after, ref, 'slice')];
  const drift = then && now ? contextDrift(then.parts, now.parts) : null;
  if (!then || !now || !drift) throw new Error(`${ref} did not change`);
  note(then.text, now, drift, null);
  return ref;
});

const resumes = unfinished
  .filter(({ reason }) => reason !== null)
  .slice(0, 6)
  .map(({ reason }) => {
    const input = { parentRunId: RUN, targetRef: 'a#t', scope: 'chain', revision: '68a7713c697aa92f', unfinished: reason as string };
    return { ...input, note: buildResumeNote(input) };
  });

function repositoryDiffs(): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-golden-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env });
  const write = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = (message: string) => {
    git('add', '-A');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  };
  try {
    git('init', '-q', '-b', 'main');
    write('kept.txt', 'one\ntwo\n');
    write('gone.txt', 'gone\n');
    write('old name.txt', 'a long enough text\nto be recognised\nas the same file\n');
    write('image.bin', Buffer.from([0, 1, 2, 3]));
    write('tab\tand\nline.txt', 'odd name\n');
    commit('before');
    write('kept.txt', 'one\n2\nthree\n');
    rmSync(join(dir, 'gone.txt'));
    renameSync(join(dir, 'old name.txt'), join(dir, 'new näme.txt'));
    write('image.bin', Buffer.from([0, 9, 9, 9, 9]));
    write('tab\tand\nline.txt', 'odd name\nmore\n');
    write('src/new.txt', 'no newline at the end');
    commit('after');
    const shown = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative'];
    return [
      git('diff', ...shown, '-M', '--raw', '-z', '--numstat', '-z', 'HEAD~1', 'HEAD', '--'),
      git('diff', ...shown, '-M', '--raw', '-z', '--numstat', '-z', '--patch', 'HEAD~1', 'HEAD', '--'),
      git('diff', ...shown, '-C', '--find-copies-harder', '--raw', '-z', '--numstat', '-z', '--patch', 'HEAD~1', 'HEAD', '--'),
      git('diff', ...shown, '-M', '--raw', '-z', '--numstat', '-z', 'HEAD', 'HEAD', '--'),
    ];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const outputs = repositoryDiffs();
const bundles = [...outputs, ...outputs.flatMap((output) => [0.1, 0.35, 0.6, 0.9].map((share) => output.slice(0, Math.floor(output.length * share)))), 'nothing like a diff', ':bad\0x'].map(
  (output) => ({ output, bundle: parseDiffBundle(output) })
);

const kept = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { stored?: unknown }).stored : undefined;
const stored = seen
  ? (JSON.parse(readFileSync(seen, 'utf8')) as Run[]).map((run) => ({
      ...run,
      command: run.command.map((part) => (part.startsWith('/') ? `/programs/${part.split('/').at(-1)}` : part)),
      worktreePath: run.worktreePath && `${HOME}/${run.id}`,
    }))
  : kept;
if (!stored) throw new Error('Name a file with records the old program wrote');

const cutText = (length: number) => `${'a'.repeat(length - 1)}😀`.slice(0, length);
const whole = stored.at(-1) as Run;
const cut = [
  { ...whole, error: null, outcome: { ...(whole.outcome ?? { commits: [], files: [], specFiles: [], added: 0, removed: 0, headCommit: null }), summary: cutText(4000) } },
  { ...whole, error: `${cutText(300)} and \\ud83d stays, 😀 too, \udc00` },
  { ...whole, branch: `sakuban/goals\ud83d-${whole.id}` },
].map((run) => ({ text: JSON.stringify(run), problem: recordProblem(run as Run, HOME) }));
const cutEvents = [cutText(40), '\\ud83d', '😀'].map((said, at) => JSON.stringify({ seq: at + 1, at: '2026-12-25T15:17:17.471Z', kind: 'text', text: said }));

const value = { home: HOME, good, branchNames, records, unfinished, blocks, notes, resumes, bundles, cut, cutEvents, stored };
mkdirSync(dirname(out), { recursive: true });
const fields = Object.entries(value).map(([key, rows]) =>
  Array.isArray(rows) ? `${JSON.stringify(key)}: [\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]` : `${JSON.stringify(key)}: ${JSON.stringify(rows)}`
);
writeFileSync(out, `{\n${fields.join(',\n')}\n}\n`);
console.log(`${notes.length} notes (${real.length} from the specification), ${blocks.length} texts, ${bundles.length} diffs, ${records.length} records`);
