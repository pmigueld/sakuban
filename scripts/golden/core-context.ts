#!/usr/bin/env bun
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { diffArrays } from 'diff';
import {
  type CompiledContext,
  type MergeChoice,
  type Placement,
  type ProposalFile,
  type RunScope,
  type SpecFileData,
  type SpecWorkspace,
  buildWorkspace,
  compileContext,
  contextDrift,
  hashText,
  listProposals,
  merge,
  resolveMerge,
} from '../../src/core';
import { alignmentTargets, buildColumns, cardLights, columnNeighbor, withChildSlot } from '../../src/lib/columns';
import { placementAt, previewDrop } from '../../src/lib/drop';

const root = resolve(import.meta.dir, '..', '..');
const out = join(root, 'crates', 'sakuban-core', 'tests', 'golden');

const spec = readdirSync(join(root, 'spec'))
  .filter((name) => name.endsWith('.md'))
  .sort()
  .map((path) => ({ path, content: readFileSync(join(root, 'spec', path), 'utf8') }));

type Splice = [at: number, remove: number, lines: string[]];
type StoredText = string | { spec: number; splices: Splice[] };
type ExpectedText = string | { hash: string; chars: number };

function save(name: string, value: Record<string, unknown[]>): void {
  const fields = Object.entries(value).map(([key, rows]) => `${JSON.stringify(key)}: [\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]`);
  writeFileSync(join(out, name), `{\n${fields.join(',\n')}\n}\n`);
  console.log(`${name}: ${Object.entries(value).map(([key, rows]) => `${rows.length} ${key}`).join(', ')}`);
}

function randomOf(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number): number => Math.floor(next() * limit);
  const pick = <T>(items: readonly T[]): T => items[below(items.length)];
  const chance = (share: number): boolean => next() < share;
  const list = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
  return { below, pick, chance, list };
}

type Random = ReturnType<typeof randomOf>;

const expected = (text: string, limit = 240): ExpectedText => (text.length <= limit ? text : { hash: hashText(text), chars: text.length });

const readStored = (stored: StoredText): string => {
  if (typeof stored === 'string') return stored;
  const lines = spec[stored.spec].content.split('\n');
  for (const [at, remove, added] of stored.splices) lines.splice(at, remove, ...added);
  return lines.join('\n');
};

function mutate(random: Random, lines: readonly string[], alphabet: readonly string[], edits: number): string[] {
  const result = [...lines];
  for (let edit = 0; edit < edits; edit++) {
    const at = random.below(result.length + 1);
    result.splice(at, random.below(3), ...random.list(random.below(3), () => random.pick(alphabet)));
  }
  return result;
}

function diffParts(before: readonly string[], after: readonly string[]): string {
  return diffArrays([...before], [...after])
    .map((part) => `${part.added ? '+' : part.removed ? '-' : '='}${part.value.length}`)
    .join('');
}

function words(alphabet: string, longest: number): string[] {
  const found = [''];
  let frontier = [''];
  for (let length = 1; length <= longest; length++) {
    frontier = frontier.flatMap((word) => [...alphabet].map((letter) => word + letter));
    found.push(...frontier);
  }
  return found;
}

function describeMerge(base: string, mine: string, theirs: string) {
  const result = merge(base, mine, theirs);
  if (result.clean) return { text: expected(result.text) };
  const all = (choice: MergeChoice) => expected(resolveMerge(base, mine, theirs, result.conflicts.map(() => choice)));
  const turns: MergeChoice[] = ['mine', 'theirs', 'both'];
  return {
    conflicts: result.conflicts.map((c) => [expected(c.base), expected(c.mine), expected(c.theirs), c.mineDeleted, c.theirsDeleted]),
    mine: all('mine'),
    theirs: all('theirs'),
    both: all('both'),
    turns: expected(resolveMerge(base, mine, theirs, result.conflicts.map((_, index) => turns[index % 3]))),
  };
}

function flatMerge(base: string, mine: string, theirs: string): string {
  const result = merge(base, mine, theirs);
  if (result.clean) return `=${result.text}`;
  return result.conflicts.map((c) => `!${c.base}|${c.mine}|${c.theirs}|${Number(c.mineDeleted)}${Number(c.theirsDeleted)}`).join('');
}

const PROSE = [
  '',
  '',
  'The author keeps the plan.',
  'A run is one model.',
  '- one item',
  '- another item',
  '## Runs',
  '```',
  'Größe, naïve, 設計書 and 🧭',
  'trailing space ',
  '\r',
  'windows line\r',
];

function specSplices(random: Random, index: number, edits: number): Splice[] {
  const lines = spec[index].content.split('\n');
  return random.list(edits, () => {
    const at = random.below(lines.length + 1);
    const added = random.list(random.below(3), () => (random.chance(0.4) ? random.pick(lines) : random.pick(PROSE)));
    const splice: Splice = [at, random.below(4), added];
    lines.splice(...([splice[0], splice[1], ...added] as [number, number, ...string[]]));
    return splice;
  });
}

function mergeGolden(): void {
  const short = words('ABC', 5);
  const everyDiff = short.map((before) => [before, hashText(short.map((after) => diffParts([...before], [...after])).join(';'))]);

  const random = randomOf(20261225);
  const diffs = random.list(1200, (index) => {
    const letters = index % 3 === 0 ? 'AB' : index % 3 === 1 ? 'ABCD' : 'ABCDEFGHIJKLMNOP';
    const before = random.list(random.below(index < 900 ? 24 : 160), () => random.pick([...letters]));
    const after = index % 4 === 0 ? random.list(random.below(24), () => random.pick([...letters])) : mutate(random, before, [...letters], 1 + random.below(8));
    return [before.join(''), after.join(''), diffParts(before, after)];
  });

  const trios = [...new Set(words('ABC_', 3).map((word) => [...word].map((letter) => (letter === '_' ? '' : letter)).join('\n')))];
  const everyMerge = trios.map((base) => [base, hashText(trios.map((mine) => trios.map((theirs) => flatMerge(base, mine, theirs)).join('\u0001')).join('\u0002'))]);

  const merges = random.list(1500, (index) => {
    const alphabet = index % 3 === 0 ? ['A', 'B', 'C', ''] : index % 3 === 1 ? ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] : PROSE;
    const base = random.list(random.below(16), () => random.pick(alphabet));
    const mine = mutate(random, base, alphabet, random.below(4));
    const theirs = mutate(random, random.chance(0.2) ? mine : base, alphabet, random.below(4));
    const texts = [base, mine, theirs].map((lines) => lines.join('\n'));
    return [...texts, describeMerge(texts[0], texts[1], texts[2])];
  });
  const chapters = random.list(210, (index) => {
    const at = index % spec.length;
    const base: StoredText = { spec: at, splices: [] };
    const mine: StoredText = { spec: at, splices: specSplices(random, at, 1 + random.below(8)) };
    const theirs: StoredText = { spec: at, splices: specSplices(random, at, 1 + random.below(8)) };
    return [base, mine, theirs, describeMerge(readStored(base), readStored(mine), readStored(theirs))];
  });

  save('context-merge.json', { everyDiff, diffs, everyMerge, merges: [...merges, ...chapters] });
}

const fileOf = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const TITLES = ['Runs', 'Runs', 'Agents and their tools', 'Größe & Maß', '設計書', 'A "quoted" <tag>', 'Close </target>', 'Open <lineage-2 now', 'New section', '🧭 Compass', 'Old idea'];

const BODIES = [
  'The author keeps the plan.',
  'A run is one model,\nimplementing one slice.',
  'Ends with `</target>` and `</section-2>`.',
  'Opens `<preamble` and <chapter-3 key="x">.',
  '```\n# not a heading\n[[#s0-0]]\n```',
  'Größe, naïve, 設計書 and 🧭\u00a0',
  'Trailing space   ',
  '- one\n- two\n\n\n- three',
  '',
];

interface Draft {
  level: number;
  title: string;
  marker: string | null;
  body: string;
}

const draftText = (draft: Draft): string => {
  const heading = `${'#'.repeat(draft.level)} ${draft.title}${draft.marker === null ? '' : ` <!-- section:${draft.marker} -->`}`;
  return draft.body === '' ? heading : `${heading}\n\n${draft.body}`;
};

function randomLink(random: Random, keys: readonly string[], ids: readonly string[]): string {
  const key = random.pick(keys);
  const id = random.pick(ids);
  return random.pick([`[[${key}#${id}]]`, `[[#${id}]]`, `[[${key}]]`, `[[${key}#${random.pick(TITLES)}|label]]`, `[[${key.replace(/^.*\/|^\d+-/g, '')}]]`, '[[nowhere#missing]]', `[[${random.pick(TITLES)}]]`]);
}

function randomFiles(random: Random): SpecFileData[] {
  const count = 1 + random.below(4);
  const keys = random.list(count, (index) => random.pick([`0${index}-chapter${index}`, `parts/0${index}-part${index}`, `${index}0 Notes ${index}`]));
  const ids = keys.flatMap((_, chapter) => ['a', 'b', 'c'].map((letter) => `s${chapter}-${letter}`));
  return keys.map((key, chapter) => {
    const front: string[] = [];
    if (random.chance(0.4)) front.push(`title: ${random.pick(TITLES)}`);
    if (random.chance(0.25)) front.push('context: always');
    if (random.chance(0.45)) front.push(`parent: "${randomLink(random, keys, ids)}"`);
    const blocks: string[] = front.length > 0 ? [['---', ...front, '---'].join('\n')] : [];
    if (random.chance(0.6)) blocks.push(random.pick(BODIES));
    random.list(random.below(7), (index) => {
      const id = `s${chapter}-${['a', 'b', 'c'][index] ?? index}`;
      const marker = random.chance(0.6) ? `id="${id}"${random.chance(0.3) ? ' status="ready"' : ''}${random.chance(0.25) ? ' context="always"' : ''}` : null;
      const links = random.list(random.below(4), () => randomLink(random, keys, ids)).join(' and ');
      blocks.push(draftText({ level: 1 + random.below(random.chance(0.2) ? 6 : 3), title: random.pick(TITLES), marker, body: [random.pick(BODIES), links].filter(Boolean).join('\n\n') }));
    });
    let text = `${blocks.join('\n\n')}${random.pick(['', '\n', '\n\n'])}`;
    if (random.chance(0.15)) text = text.replace(/\n/g, '\r\n');
    if (random.chance(0.05)) text = `\uFEFF${text}`;
    return fileOf(`${key}.md`, text);
  });
}

const SCOPES: readonly RunScope[] = ['slice', 'chain'];

const flatParts = (context: CompiledContext): string => context.parts.map((part) => [part.role, part.ref, part.title, part.chars, part.hash].join('|')).join('\n');

const flatRefs = (context: CompiledContext): string => `${context.includedRefs.join(',')}\n${context.coveredRefs.join(',')}`;

function describeContext(ws: SpecWorkspace, ref: string, scope: RunScope, specDir: string | undefined, limits: { parts: number; text: number }) {
  const context = compileContext(ws, ref, scope, specDir === undefined ? {} : { specDir })!;
  const { revision, chars, tokensEstimate } = context;
  return [ref, scope, revision, chars, tokensEstimate, expected(flatParts(context), limits.parts), expected(flatRefs(context), limits.parts), expected(context.text, limits.text)];
}

function contextGolden(): void {
  const ws = buildWorkspace(spec.map((file) => fileOf(file.path, file.content)));
  const inFull = new Set(['00-vision', '02-context', '03-execution'].map((key) => ws.chapterByKey.get(key)!.sections[2].ref));
  const chapters = ws.sections.flatMap((section) =>
    SCOPES.map((scope) => describeContext(ws, section.ref, scope, undefined, { parts: 100_000, text: inFull.has(section.ref) ? 1_000_000 : 0 }))
  );

  const random = randomOf(8080);
  const workspaces = random.list(260, (index) => {
    const files = randomFiles(random);
    const specDir = random.pick([undefined, undefined, 'docs/spec', 'spec</target>', 'a <brief b']);
    const built = buildWorkspace(files);
    const at = random.below(files.length);
    const lines = files[at].content.split('\n');
    lines.splice(random.below(lines.length + 1), random.below(2), random.pick(['A line added since.', '', '## Added since', 'See [[#s0-a]]']));
    const edited = fileOf(files[at].path, lines.join('\n'));
    const later = buildWorkspace(files.map((file, place) => (place === at ? edited : file)));
    const rows = built.sections.flatMap((section) =>
      SCOPES.map((scope) => {
        const now = compileContext(later, section.ref, scope);
        const drift = now && contextDrift(compileContext(built, section.ref, scope)!.parts, now.parts);
        return [...describeContext(built, section.ref, scope, specDir, { parts: 0, text: index % 40 === 0 ? 10_000 : 0 }), drift ? [drift.target, ...drift.context] : drift];
      })
    );
    return { files: files.map((file) => [file.path, file.content]), specDir: specDir ?? null, edited: [at, edited.content], rows };
  });

  const twinFiles = [
    ['a.MD', 'The first twin.\n\n# Shouted\n\n## Below'],
    ['a.md', 'The second twin.\n\n# Quiet\n\nSee [[c]].'],
    ['b.md', '---\nparent: "[[a#quiet]]"\n---\n# Reader\n\nSee [[c]], [[a]] and [[a.MD]].\n\n## Deeper\n\nSee [[a#shouted]] and [[a#quiet]].'],
    ['c.md', '# Last\n\nSee [[a]] and [[b]].'],
  ];
  const twinSpec = buildWorkspace(twinFiles.map(([path, content]) => fileOf(path, content)));
  const twinRows = twinSpec.sections.flatMap((section) => SCOPES.map((scope) => describeContext(twinSpec, section.ref, scope, undefined, { parts: 10_000, text: 10_000 })));

  save('context-compile.json', { chapters, workspaces, twins: [{ files: twinFiles, rows: twinRows }] });
}

const PLACEMENTS: readonly Placement[] = ['before', 'after', 'child'];

const LIGHTS = { selected: 'S', within: 'W', lineage: 'L', near: 'N', far: 'F' } as const;

const flatColumns = (columns: ReturnType<typeof buildColumns>): string =>
  columns
    .map((column) =>
      [
        column.depth,
        ...column.groups.map((group) =>
          [group.key, group.chapterKey, group.parentRef ?? '-', group.label ?? '-', group.preamble ?? '-', group.sections.map((section) => section.ref).join(','), group.slot ?? '-'].join('|')
        ),
      ].join('\n')
    )
    .join('\n\n');

const REFUSED: Record<string, string> = {
  'The section is already there.': 'P',
  'A section cannot go inside itself.': 'I',
  'That would put a heading below level 6, the deepest Markdown has.': 'D',
  'Sections move within their own chapter.': 'C',
};

function flatDrops(ws: SpecWorkspace, ref: string, placement: Placement): string {
  return ws.sections
    .map((target) => {
      const preview = previewDrop(ws, ref, target.ref, placement);
      if (!preview.ok) return REFUSED[preview.text] ?? preview.text;
      return `${preview.fromLevel}${preview.level}${preview.parentRef === null ? '-' : ws.sections.findIndex((section) => section.ref === preview.parentRef)}`;
    })
    .join(' ');
}

function describeColumns(ws: SpecWorkspace, limit: number) {
  const columns = buildColumns(ws);
  return {
    columns: expected(flatColumns(columns), limit),
    first: [columnNeighbor(ws, null, 'up'), columnNeighbor(ws, 'gone#gone', 'down')],
    rows: ws.sections.map((section) => {
      const lights = cardLights(ws, section.ref);
      return [
        section.ref,
        expected(flatColumns(withChildSlot(columns, ws, section.ref)), 0),
        expected(ws.sections.map((other) => LIGHTS[lights.get(other.ref)!] ?? '.').join(''), limit),
        expected([...alignmentTargets(ws, section.ref)].sort((a, b) => a[0] - b[0]).map(([depth, refs]) => `${depth}:${refs.join(',')}`).join(' '), limit),
        columnNeighbor(ws, section.ref, 'up'),
        columnNeighbor(ws, section.ref, 'down'),
        ...PLACEMENTS.map((placement) => expected(flatDrops(ws, section.ref, placement), limit)),
      ];
    }),
  };
}

function placementRows(): [number, number, string][] {
  const letter = { before: 'B', after: 'A', child: 'C' } as const;
  return [0, 1, 50, 100, 200, 256.5, 257, 257.5, 300, 640].flatMap((width) =>
    [0, 1, 40, 64.5].map((height): [number, number, string] => {
      const across = Array.from({ length: 4 * 90 }, (_, step) => width + 2 - step / 4);
      const down = [-1, 0, height / 2 - 0.125, height / 2, height / 2 + 0.125, height, height + 1];
      const box = { left: 0, top: 0, width, height };
      return [width, height, down.map((y) => across.map((x) => letter[placementAt(box, x, y)]).join('')).join(' ')];
    })
  );
}

function columnsGolden(): void {
  const ws = buildWorkspace(spec.map((file) => fileOf(file.path, file.content)));
  const random = randomOf(5150);
  const workspaces = random.list(160, () => {
    const files = randomFiles(random);
    return { files: files.map((file) => [file.path, file.content]), ...describeColumns(buildWorkspace(files), 0) };
  });
  save('context-columns.json', { chapters: [describeColumns(ws, 100_000)], workspaces, placements: placementRows() });
}

const SHAPE_LINES = [
  '# One',
  '# One <!-- section:id="one" -->',
  '## Two <!-- section:id="two" -->',
  '## Two <!-- section:id="two" status="done" -->',
  '### Three <!-- section:id="three" -->',
  '# Untitled',
  '',
  'text',
  '<!-- section:id="four" -->',
  '```',
  '---',
  'title: Chapter',
];

const NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Größe', '設計書'];

function randomDrafts(random: Random): Draft[] {
  const names = NAMES.filter(() => random.chance(0.7));
  return names.map((title, index) => ({ level: index === 0 ? 1 : 1 + random.below(4), title, marker: random.chance(0.6) ? `id="${title.toLowerCase()}"` : null, body: random.pick(BODIES) }));
}

function rework(random: Random, drafts: readonly Draft[], edits: number): Draft[] {
  const result = drafts.map((draft) => ({ ...draft }));
  for (let edit = 0; edit < edits; edit++) {
    const at = random.below(result.length + 1);
    const draft = result[at];
    const action = random.below(8);
    if (!draft || action === 0) {
      result.splice(at, 0, { level: 1 + random.below(3), title: `Added ${random.below(4)}`, marker: random.chance(0.5) ? `id="added-${random.below(4)}" status="draft"` : null, body: random.pick(BODIES) });
    } else if (action === 1) result.splice(at, 1 + random.below(2));
    else if (action === 2) result.splice(random.below(result.length), 0, ...result.splice(at, 1));
    else if (action === 3) draft.title = random.pick(NAMES);
    else if (action === 4) draft.level = 1 + random.below(4);
    else if (action === 5) draft.marker = random.pick([null, `id="${draft.title.toLowerCase()}" status="done"`]);
    else draft.body = `${draft.body}\n\nEdited ${random.below(3)}.`.trim();
  }
  return result;
}

function draftChapter(random: Random, drafts: readonly Draft[]): string {
  const opening = random.chance(0.08) ? 'Another opening.' : 'An opening.';
  const front = random.chance(0.08) ? '---\ntitle: Renamed\n---' : '---\ntitle: Chapter\n---';
  const text = `${[front, opening, ...drafts.map(draftText)].join('\n\n')}${random.chance(0.9) ? '\n' : ''}`;
  return random.chance(0.1) ? text.replace(/\n/g, '\r\n') : text;
}

interface StoredVersions {
  path: string;
  base: StoredText | null;
  proposed: StoredText | null;
  now: StoredText | null;
}

function randomVersions(random: Random, kind: number, index: number): StoredVersions {
  const path = `0${index + 1}-chapter.md`;
  const lost = (text: StoredText): StoredText | null => (random.chance(0.06) ? null : text);
  if (kind === 0) {
    const text = () => lost(random.list(random.below(9), () => random.pick(SHAPE_LINES)).join('\n'));
    return { path, base: text(), proposed: text(), now: text() };
  }
  if (kind === 1) {
    const at = random.below(spec.length);
    const text = () => lost({ spec: at, splices: specSplices(random, at, 1 + random.below(6)) });
    return { path: spec[at].path, base: { spec: at, splices: [] }, proposed: text(), now: random.chance(0.5) ? { spec: at, splices: [] } : text() };
  }
  const base = randomDrafts(random);
  if (random.chance(0.05)) return { path, base: null, proposed: draftChapter(random, base), now: null };
  const text = () => lost(draftChapter(random, rework(random, base, random.below(5))));
  return { path, base: lost(draftChapter(random, base)), proposed: text(), now: random.chance(0.4) ? draftChapter(random, base) : text() };
}

function proposalsGolden(): void {
  const random = randomOf(31337);
  const cases = random.list(1100, (index) => {
    const kind = index < 300 ? 0 : index < 450 ? 1 : 2;
    const stored = random.list(kind === 1 ? 1 : 1 + random.below(2), (at) => randomVersions(random, kind, at));
    const read = (text: StoredText | null): string | null => (text === null ? null : readStored(text));
    const files: ProposalFile[] = stored.map(({ path, base, proposed }) => ({ path, base: read(base), proposed: read(proposed) }));
    const { proposals, beyond } = listProposals(files, (path) => read(stored.find((file) => file.path === path)!.now));
    const limit = 120;
    return {
      files: stored,
      proposals: proposals.map((p) => [
        p.kind,
        p.key,
        p.path,
        p.sectionId,
        p.title,
        expected(p.base, limit),
        expected(p.current, limit),
        expected(p.proposed, limit),
        p.insert === null ? null : expected(p.insert, limit),
        p.beforeId,
        p.edited,
      ]),
      beyond,
    };
  });
  const kinds = new Map<string, number>();
  for (const row of cases) for (const [kind] of row.proposals) kinds.set(kind as string, (kinds.get(kind as string) ?? 0) + 1);
  console.log(`  ${[...kinds].map(([kind, count]) => `${count} ${kind}`).join(', ')}, ${cases.filter((row) => row.beyond.length > 0).length} beyond`);
  save('context-proposals.json', { cases });
}

mkdirSync(out, { recursive: true });
save('context-spec.json', { files: spec.map((file) => [file.path, file.content]) });
mergeGolden();
contextGolden();
columnsGolden();
proposalsGolden();
