import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkspace } from '../../src/core';
import { buildContentsRows } from '../../src/features/contents/contentsRows';
import { plainLine, searchSpec } from '../../src/features/shell/QuickSwitcher';

const OUT = join(import.meta.dir, '../../crates/sakuban-ui/tests/shell');

let seed = 20260611;
const next = (below: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * below);
};
const pick = <T>(from: T[]): T => from[next(from.length)];
const times = <T>(count: number, make: (at: number) => T): T[] => Array.from({ length: count }, (_, at) => make(at));

const WORDS = ['Runs', 'run', 'Engine', 'the', 'Größe', 'naïve', 'ΟΔΟΣ', '日本', '🎉', 'a/b', '50%', 'Agents', 'margin', '`code`', '**bold**', 'x'];
const TOKENS = ['**', '__', '`', '[[a|b]]', '[[c#d]]', '[[|', ']]', '|', ' | ', '- ', '+ ', '> ', '* ', '1. ', '12.  ', '<!-- c -->', '<!--', '-->', ' ', '  ', '\t', 'word', 'é', '🎉', '\u00a0', '·', '--'];
const lines = [...new Set(times(500, () => times(1 + next(9), () => pick(TOKENS)).join('')))].map((line) => [line, plainLine(line)]);

const words = (count: number) => times(count, () => pick(WORDS)).join(' ');
const body = () => times(next(4), () => pick([words(3 + next(8)), words(30), `- ${words(4)}`, `| ${words(2)} | ${words(2)} |`, '```\n# not a title\n```', ''])).join('\n\n');
const section = (level: number) => {
  const mark = next(4) === 0 ? ` <!-- section:id="${pick(['own', 'a-b', 'runs', 'x'])}" status="${pick(['done', 'todo', 'in-progress', 'odd'])}" -->` : '';
  return `${'#'.repeat(level)} ${words(1 + next(3))}${mark}\n\n${body()}`;
};
const chapter = () => {
  const start = next(5) === 0 ? body() : section(1);
  return `${[start, ...times(next(7), () => section(1 + next(5)))].join('\n\n')}\n`;
};
const files = () =>
  times(next(5), (at) => {
    const content = chapter();
    return { path: pick([`0${at}-part.md`, `sub/${at}-deep.md`, `${at} odd name.md`, `${at}-50%.md`]), content, hash: `h${at}` };
  });
const distinct = (all: ReturnType<typeof files>) => [...new Map(all.map((file) => [file.path, file])).values()];

const searched = times(40, () => distinct(files())).map((all) => {
  const spec = buildWorkspace(all);
  const queries = ['', ' RUN ', 'the', 'größe', 'οδος', '日本', '%', '/', ...times(3, () => words(1 + next(2)))];
  const found = [...new Set(queries)].map((query) => [query, searchSpec(spec, query).map((hit) => [hit.kind, hit.ref, hit.title, hit.context, hit.chapter])]);
  return { files: all.map((file) => [file.path, file.content]), found };
});

const rows = times(60, () => distinct(files())).map((all) => {
  const spec = buildWorkspace(all);
  const refs = spec.sections.map((one) => one.ref);
  const selected = refs.length && next(5) ? pick(refs) : null;
  const viewed = refs.length && next(3) ? pick(refs) : null;
  const closed = spec.chapters.filter(() => next(3) === 0).map((one) => one.key);
  const runs = refs.filter(() => next(4) === 0).map((ref) => [ref, 1 + next(3), next(2) === 0] as const);
  const model = buildContentsRows(
    spec,
    selected,
    viewed,
    Object.fromEntries(closed.map((key) => [key, true])),
    new Map(runs.map(([ref, count, active]) => [ref, { count, active }]))
  );
  const expected = model.rows.map((row, at) => ({
    kind: row.kind,
    value: row.value,
    title: row.label,
    level: row.level,
    position: row.posinset,
    siblings: row.setsize,
    branch: row.branch,
    here: row.here,
    lineage: row.kind === 'section' && row.lineage,
    selected: row.selected,
    open: row.kind === 'chapter' ? row.open : null,
    runs: row.runs ? row.runs.count : 0,
    status: (row.kind === 'chapter' ? row.title?.status : row.section.status) ?? null,
    parent: model.parentIndex.get(row.value) ?? null,
    at,
  }));
  return { files: all.map((file) => [file.path, file.content]), selected, viewed, closed, runs, rows: expected };
});

const written = (entries: unknown[]) => `[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]`;
writeFileSync(join(OUT, 'finding.json'), `{"lines": ${written(lines)},\n"specs": ${written(searched)}}\n`);
writeFileSync(join(OUT, 'rows.json'), `${written(rows)}\n`);
console.log(`${lines.length} lines, ${searched.length} searched specs, ${rows.length} contents, ${rows.reduce((sum, one) => sum + one.rows.length, 0)} rows`);
