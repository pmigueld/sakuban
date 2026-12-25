#!/usr/bin/env bun
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { diffArrays } from 'diff';
import { type MergeChoice, hashText, merge, resolveMerge } from '../../src/core';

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

mkdirSync(out, { recursive: true });
save('context-spec.json', { files: spec.map((file) => [file.path, file.content]) });
mergeGolden();
