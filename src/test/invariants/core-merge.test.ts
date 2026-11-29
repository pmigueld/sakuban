import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { diffArrays } from 'diff';
import { MergeChoice, MergeConflict, merge, resolveMerge, type MergeResult } from '../../core';
import { chapterContents } from './coreArbitraries';

const ALPHABET = ['A', 'B', 'C', ''] as const;
const TRIOS = [...new Set(chapterContents(ALPHABET, 3))].filter((text) => text !== '');
const textOf = fc.array(fc.constantFrom(...ALPHABET), { maxLength: 8 }).map((lines) => lines.join('\n'));

const lineCache = new Map<string, string[]>();
const linesOf = (text: string): string[] => {
  const known = lineCache.get(text);
  if (known) return known;
  const lines = text === '' ? [] : text.split('\n');
  lineCache.set(text, lines);
  return lines;
};

interface BaseRange {
  start: number;
  end: number;
}

interface PairDiff {
  added: string[];
  ranges: BaseRange[];
  counts: { added: number; removed: number };
}

const pairDiffs = new Map<string, PairDiff>();
const pairDiff = (base: string, side: string): PairDiff => {
  const at = `${base}\u0000${side}`;
  const known = pairDiffs.get(at);
  if (known) return known;
  const added: string[] = [];
  const ranges: BaseRange[] = [];
  const counts = { added: 0, removed: 0 };
  let cursor = 0;
  let open: BaseRange | null = null;
  for (const part of diffArrays(linesOf(base), linesOf(side))) {
    if (part.removed || part.added) {
      open ??= { start: cursor, end: cursor };
      if (part.added) {
        added.push(...part.value);
        counts.added += part.value.length;
      } else {
        cursor += part.value.length;
        counts.removed += part.value.length;
      }
      open.end = cursor;
    } else {
      if (open) {
        ranges.push(open);
        open = null;
      }
      cursor += part.value.length;
    }
  }
  if (open) ranges.push(open);
  const made = { added, ranges, counts };
  pairDiffs.set(at, made);
  return made;
};

const addedLines = (base: string, side: string): string[] => pairDiff(base, side).added;
const baseRanges = (base: string, side: string): BaseRange[] => pairDiff(base, side).ranges;
const changeCounts = (base: string, side: string): { added: number; removed: number } => pairDiff(base, side).counts;

const containsInOrder = (wanted: readonly string[], text: string): boolean => {
  let at = 0;
  for (const line of linesOf(text)) if (at < wanted.length && wanted[at] === line) at++;
  return at === wanted.length;
};

const inserts = (range: BaseRange): boolean => range.start === range.end;

const overlap = (a: BaseRange, b: BaseRange): boolean => {
  if (inserts(a) && inserts(b)) return a.start === b.start;
  if (inserts(a)) return b.start < a.start && a.start < b.end;
  if (inserts(b)) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
};

const changesTouchedEachOther = (base: string, mine: string, theirs: string): boolean =>
  baseRanges(base, mine).some((ours) => baseRanges(base, theirs).some((yours) => overlap(ours, yours)));

const sidesSwapped = (a: readonly MergeConflict[], b: readonly MergeConflict[]): boolean =>
  a.length === b.length &&
  a.every(
    (conflict, index) =>
      conflict.base === b[index].base &&
      conflict.mine === b[index].theirs &&
      conflict.theirs === b[index].mine &&
      conflict.mineDeleted === b[index].theirsDeleted &&
      conflict.theirsDeleted === b[index].mineDeleted
  );

function judge(result: MergeResult, backwards: MergeResult, base: string, mine: string, theirs: string): string[] {
  const found: string[] = [];
  const note = (what: string, detail?: unknown) =>
    found.push(`${what}: ${JSON.stringify({ base, mine, theirs })}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);

  if (mine === base) {
    if (!result.clean || result.text !== theirs) note('a side equal to the base should take the other side', result);
    return found;
  }
  if (theirs === base) {
    if (!result.clean || result.text !== mine) note('a side equal to the base should take the other side', result);
    return found;
  }
  if (mine === theirs) {
    if (!result.clean || result.text !== mine) note('two sides that agree should take that text', result);
    return found;
  }

  if (backwards.clean !== result.clean) note('swapping the sides should swap the outcome', { result, backwards });
  if (result.clean && backwards.clean) {
    if (backwards.text !== result.text) note('swapping the sides should keep the merged text', { result, backwards });
    if (result.text !== '') {
      if (!containsInOrder(addedLines(base, mine), result.text)) note('a clean merge should keep every line mine added', result);
      if (!containsInOrder(addedLines(base, theirs), result.text)) note('a clean merge should keep every line theirs added', result);
      if (!changesTouchedEachOther(base, mine, theirs)) {
        const ours = changeCounts(base, mine);
        const yours = changeCounts(base, theirs);
        const expected = linesOf(base).length - ours.removed - yours.removed + ours.added + yours.added;
        if (linesOf(result.text).length !== expected) note('a clean merge should keep both sides’ additions and removals', { result, expected });
      }
    }
    return found;
  }
  if (result.clean || backwards.clean) return found;

  if (!sidesSwapped(result.conflicts, backwards.conflicts)) note('swapping the sides should swap each conflict', { result, backwards });
  if (!changesTouchedEachOther(base, mine, theirs)) note('a conflict should only come from changes that touch', result.conflicts);
  const choices = (choice: MergeChoice) => result.conflicts.map(() => choice);
  const ours = resolveMerge(base, mine, theirs, choices('mine'));
  const yours = resolveMerge(base, mine, theirs, choices('theirs'));
  const both = resolveMerge(base, mine, theirs, choices('both'));
  if (ours !== '' && !containsInOrder(addedLines(base, mine), ours)) note('choosing mine everywhere should keep every line mine added', { result, ours });
  if (yours !== '' && !containsInOrder(addedLines(base, theirs), yours)) note('choosing theirs everywhere should keep every line theirs added', { result, yours });
  if (both !== '' && !containsInOrder(addedLines(base, mine), both)) note('choosing both should keep every line mine added', { result, both });
  if (both !== '' && !containsInOrder(addedLines(base, theirs), both)) note('choosing both should keep every line theirs added', { result, both });
  for (const conflict of result.conflicts) {
    if (conflict.mine === conflict.theirs && conflict.mineDeleted === conflict.theirsDeleted) note('a conflict whose sides agree is not a conflict', conflict);
    if (conflict.mineDeleted && conflict.theirsDeleted) note('both sides deleted the lines, which is not a conflict', conflict);
    if (conflict.mineDeleted && conflict.mine !== '') note('a deleted side has no text', conflict);
    if (conflict.theirsDeleted && conflict.theirs !== '') note('a deleted side has no text', conflict);
  }
  return found;
}

const problems = (base: string, mine: string, theirs: string): string[] =>
  judge(merge(base, mine, theirs), merge(base, theirs, mine), base, mine, theirs);

describe('a three-way merge of lines', () => {
  it('keeps each side unchanged where only the other changed, and agrees with itself when both made the same change', () => {
    fc.assert(
      fc.property(textOf, textOf, (base, side) => {
        expect(merge(base, base, side)).toEqual({ clean: true, text: side });
        expect(merge(base, side, base)).toEqual({ clean: true, text: side });
        expect(merge(base, side, side)).toEqual({ clean: true, text: side });
      }),
      { numRuns: 300 }
    );
  });

  it('holds its properties for every base, mine and theirs of up to three lines over A, B, C and an empty line', { timeout: 240_000 }, () => {
    const found: string[] = [];
    for (const base of TRIOS) {
      for (let i = 0; i < TRIOS.length; i++) {
        for (let j = i; j < TRIOS.length; j++) {
          const mine = TRIOS[i];
          const theirs = TRIOS[j];
          const result = merge(base, mine, theirs);
          if (mine === theirs) {
            found.push(...judge(result, result, base, mine, theirs));
            continue;
          }
          const backwards = merge(base, theirs, mine);
          found.push(...judge(result, backwards, base, mine, theirs));
          found.push(...judge(backwards, result, base, theirs, mine));
        }
      }
    }
    expect(found.slice(0, 12)).toEqual([]);
  });

  it('holds its properties for longer texts too', () => {
    fc.assert(
      fc.property(textOf, textOf, textOf, (base, mine, theirs) => {
        expect(problems(base, mine, theirs)).toEqual([]);
      }),
      { numRuns: 400 }
    );
  });

  it('conflicts exactly when both sides change overlapping base lines or insert differently at one point', () => {
    const conflicting = (base: string, mine: string, theirs: string) => {
      const result = merge(base, mine, theirs);
      expect(result.clean).toBe(false);
      return result.clean ? [] : result.conflicts;
    };
    expect(conflicting('A\nB\nC', 'A\nX\nC', 'A\nY\nC')).toEqual([{ base: 'B', mine: 'X', theirs: 'Y', mineDeleted: false, theirsDeleted: false }]);
    expect(merge('A\nB\nC', 'A\nX\nC', 'A\nX\nC')).toEqual({ clean: true, text: 'A\nX\nC' });
    expect(conflicting('A\nB', 'A\nX\nB', 'A\nY\nB')).toEqual([{ base: '', mine: 'X', theirs: 'Y', mineDeleted: false, theirsDeleted: false }]);
    expect(merge('A\nB', 'A\nX\nB', 'A\nX\nB')).toEqual({ clean: true, text: 'A\nX\nB' });
    expect(conflicting('A\nB\nC', 'A\nX\nC', 'A\nX\nY\nC')).toEqual([{ base: 'B', mine: 'X', theirs: 'X\nY', mineDeleted: false, theirsDeleted: false }]);
    expect(merge('A\nB\nC', 'A\nX\nB\nC', 'A\nB2\nC')).toEqual({ clean: true, text: 'A\nX\nB2\nC' });
    expect(merge('A\nB\nC', 'A\nX\nC', 'A\nB\nC\nD')).toEqual({ clean: true, text: 'A\nX\nC\nD' });
    expect(merge('A\nB\nC', 'A\nC', 'A\nB\nD')).toEqual({ clean: true, text: 'A\nD' });
    expect(conflicting('A\nB\nC\nD', 'A\nB\nX\nC\nD', 'A\nY\nD')).toEqual([{ base: 'B\nC', mine: 'B\nX\nC', theirs: 'Y', mineDeleted: false, theirsDeleted: false }]);
    expect(merge('A\nB\nC\nD', 'A\nX\nB\nC\nD', 'A\nY\nD')).toEqual({ clean: true, text: 'A\nX\nY\nD' });
    expect(merge('A\nB\nC\nD', 'A\nB\nC\nX\nD', 'A\nY\nD')).toEqual({ clean: true, text: 'A\nY\nX\nD' });
  });

  it('tells a side that deleted the lines apart from a side that wrote a blank line', () => {
    const result = merge('A\nB\nC', 'A\nC', 'A\n\nC');
    expect(result.clean).toBe(false);
    if (result.clean) return;
    expect(result.conflicts).toEqual([{ base: 'B', mine: '', theirs: '', mineDeleted: true, theirsDeleted: false }]);
    const swapped = merge('A\nB\nC', 'A\n\nC', 'A\nC');
    expect(swapped.clean).toBe(false);
    if (swapped.clean) return;
    expect(swapped.conflicts).toEqual([{ base: 'B', mine: '', theirs: '', mineDeleted: false, theirsDeleted: true }]);
  });

  it('gives back each side when it is chosen for every overlapping part, and both when both is chosen', () => {
    const base = 'A\nB\nC\nD\nE';
    const mine = 'A\nX\nC\nD\nM';
    const theirs = 'A\nY\nC\nD\nN';
    const result = merge(base, mine, theirs);
    expect(result.clean).toBe(false);
    if (result.clean) return;
    expect(result.conflicts).toEqual([
      { base: 'B', mine: 'X', theirs: 'Y', mineDeleted: false, theirsDeleted: false },
      { base: 'E', mine: 'M', theirs: 'N', mineDeleted: false, theirsDeleted: false },
    ]);
    expect(resolveMerge(base, mine, theirs, ['mine', 'mine'])).toBe(mine);
    expect(resolveMerge(base, mine, theirs, ['theirs', 'theirs'])).toBe(theirs);
    expect(resolveMerge(base, mine, theirs, ['both', 'theirs'])).toBe('A\nX\nY\nC\nD\nN');
    expect(() => resolveMerge(base, mine, theirs, ['mine'])).toThrow(RangeError);
    expect(() => resolveMerge(base, mine, theirs, ['mine', 'mine', 'mine'])).toThrow(RangeError);
    expect(resolveMerge(base, mine, mine, [])).toBe(mine);
  });
});
