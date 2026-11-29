import { beforeEach, describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { HISTORY_LIMIT, HistoryEntry, clearHistory, historySize, pushRedo, pushUndo, recordEdit, takeRedo, takeUndo } from '../../store/history';

type Operation =
  | { kind: 'record'; seq: number }
  | { kind: 'undo' }
  | { kind: 'undo-failed' }
  | { kind: 'undo-done' }
  | { kind: 'redo' }
  | { kind: 'redo-failed' }
  | { kind: 'redo-done' }
  | { kind: 'clear' };

const OPERATIONS: Operation[] = [
  { kind: 'record', seq: 0 },
  { kind: 'record', seq: 1 },
  { kind: 'record', seq: 2 },
  { kind: 'record', seq: 3 },
  { kind: 'record', seq: 4 },
  { kind: 'record', seq: 5 },
  { kind: 'undo' },
  { kind: 'undo-failed' },
  { kind: 'undo-done' },
  { kind: 'redo' },
  { kind: 'redo-failed' },
  { kind: 'redo-done' },
  { kind: 'clear' },
];

const MAX_SEQUENCE = 4;
const HISTORY_RUNS = 150;

function entryOf(seq: number, id: number): HistoryEntry {
  return {
    seq,
    key: `chapter-${id}`,
    path: `chapter-${id}.md`,
    before: `before ${id}`,
    after: `after ${id}`,
    selectedBefore: null,
    selectedAfter: null,
  };
}

class Model {
  undo: HistoryEntry[] = [];
  redo: HistoryEntry[] = [];

  private keep(stack: HistoryEntry[]): HistoryEntry[] {
    return stack.length > HISTORY_LIMIT ? stack.slice(stack.length - HISTORY_LIMIT) : stack;
  }

  record(entry: HistoryEntry): void {
    this.redo = [];
    const at = this.undo.findIndex((other) => other.seq > entry.seq);
    this.undo = this.keep(at === -1 ? [...this.undo, entry] : [...this.undo.slice(0, at), entry, ...this.undo.slice(at)]);
  }

  undoPop(): HistoryEntry | undefined {
    return this.undo.pop();
  }

  redoPop(): HistoryEntry | undefined {
    return this.redo.pop();
  }

  undoPush(entry: HistoryEntry): void {
    this.undo = this.keep([...this.undo, entry]);
  }

  redoPush(entry: HistoryEntry): void {
    this.redo = [...this.redo, entry];
  }

  clear(): void {
    this.undo = [];
    this.redo = [];
  }
}

interface Stacks {
  undo: HistoryEntry[];
  redo: HistoryEntry[];
}

function realStacks(): Stacks {
  const undo: HistoryEntry[] = [];
  for (let entry = takeUndo(); entry !== undefined; entry = takeUndo()) undo.push(entry);
  undo.reverse();
  for (const entry of undo) pushUndo(entry);
  const redo: HistoryEntry[] = [];
  for (let entry = takeRedo(); entry !== undefined; entry = takeRedo()) redo.push(entry);
  redo.reverse();
  for (const entry of redo) pushRedo(entry);
  return { undo, redo };
}

function sameEntries(real: HistoryEntry[], model: HistoryEntry[]): boolean {
  return real.length === model.length && real.every((entry, index) => entry === model[index]);
}

function ascending(stack: HistoryEntry[]): boolean {
  return stack.every((entry, index) => index === 0 || stack[index - 1].seq <= entry.seq);
}

function descending(stack: HistoryEntry[]): boolean {
  return stack.every((entry, index) => index === 0 || stack[index - 1].seq >= entry.seq);
}

function sequences(length: number): Operation[][] {
  const result: Operation[][] = [];
  const walk = (prefix: Operation[]) => {
    if (prefix.length === length) {
      result.push([...prefix]);
      return;
    }
    for (const operation of OPERATIONS) walk([...prefix, operation]);
  };
  walk([]);
  return result;
}

const ALL_SEQUENCES = Array.from({ length: MAX_SEQUENCE }, (_, depth) => sequences(depth + 1)).flat();

function checkReal(real: Stacks, sequence: readonly Operation[], violations: string[]): void {
  if (!ascending(real.undo)) violations.push(`real undo order: ${JSON.stringify(sequence)}`);
  if (!descending(real.redo)) violations.push(`real redo order: ${JSON.stringify(sequence)}`);
  const all = [...real.undo, ...real.redo];
  if (new Set(all).size !== all.length) violations.push(`real duplicate entry: ${JSON.stringify(sequence)}`);
  if (real.undo.length > HISTORY_LIMIT || real.redo.length > HISTORY_LIMIT) {
    violations.push(`real limit: ${JSON.stringify(sequence)}`);
  }
}

function runSequence(sequence: readonly Operation[], violations: string[]): void {
  clearHistory();
  const model = new Model();
  let id = 0;
  for (const operation of sequence) {
    let expected: HistoryEntry | undefined;
    switch (operation.kind) {
      case 'record': {
        const entry = entryOf(operation.seq, id);
        id += 1;
        recordEdit(entry);
        model.record(entry);
        if (historySize().redo !== 0) violations.push(`a record left a redo behind: ${JSON.stringify(sequence)}`);
        break;
      }
      case 'undo':
        expected = model.undoPop();
        if (takeUndo() !== expected) violations.push(`takeUndo: ${JSON.stringify(sequence)}`);
        break;
      case 'undo-failed':
        expected = model.undoPop();
        if (takeUndo() !== expected) violations.push(`takeUndo: ${JSON.stringify(sequence)}`);
        if (expected) {
          pushUndo(expected);
          model.undoPush(expected);
        }
        break;
      case 'undo-done':
        expected = model.undoPop();
        if (takeUndo() !== expected) violations.push(`takeUndo: ${JSON.stringify(sequence)}`);
        if (expected) {
          pushRedo(expected);
          model.redoPush(expected);
        }
        break;
      case 'redo':
        expected = model.redoPop();
        if (takeRedo() !== expected) violations.push(`takeRedo: ${JSON.stringify(sequence)}`);
        break;
      case 'redo-failed':
        expected = model.redoPop();
        if (takeRedo() !== expected) violations.push(`takeRedo: ${JSON.stringify(sequence)}`);
        if (expected) {
          pushRedo(expected);
          model.redoPush(expected);
        }
        break;
      case 'redo-done':
        expected = model.redoPop();
        if (takeRedo() !== expected) violations.push(`takeRedo: ${JSON.stringify(sequence)}`);
        if (expected) {
          pushUndo(expected);
          model.undoPush(expected);
        }
        break;
      case 'clear':
        clearHistory();
        model.clear();
        break;
    }
    const real = realStacks();
    const size = historySize();
    if (size.undo !== model.undo.length || size.redo !== model.redo.length) {
      violations.push(`size after ${operation.kind}: ${JSON.stringify(sequence)}`);
    }
    if (!sameEntries(real.undo, model.undo)) violations.push(`undo stack after ${operation.kind}: ${JSON.stringify(sequence)}`);
    if (!sameEntries(real.redo, model.redo)) violations.push(`redo stack after ${operation.kind}: ${JSON.stringify(sequence)}`);
    checkReal(real, sequence, violations);
  }
}

beforeEach(() => {
  clearHistory();
});


const TIMEOUT = 30_000;

describe('history invariants', () => {
  it(`every sequence of up to ${MAX_SEQUENCE} operations from the ${OPERATIONS.length} the editor performs keeps the real two stacks in step with a plain two-stack model, ${ALL_SEQUENCES.length} sequences in all`, { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const sequence of ALL_SEQUENCES) runSequence(sequence, violations);
    expect(ALL_SEQUENCES.length).toBe(OPERATIONS.length ** 1 + OPERATIONS.length ** 2 + OPERATIONS.length ** 3 + OPERATIONS.length ** 4);
    expect(ALL_SEQUENCES.length).toBe(30_940);
    expect(violations).toEqual([]);
  });

  it('the same holds for random sequences of up to twenty operations', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...OPERATIONS), { maxLength: 20 }), (sequence) => {
        runSequence(sequence, violations);
      }),
      { numRuns: HISTORY_RUNS }
    );
    expect(violations).toEqual([]);
  });

  it(`keeps at most the last ${HISTORY_LIMIT} edits and forgets the oldest first`, { timeout: TIMEOUT }, () => {
    const entries = Array.from({ length: HISTORY_LIMIT + 50 }, (_, seq) => entryOf(seq, seq));
    for (const entry of entries) recordEdit(entry);
    expect(historySize()).toEqual({ undo: HISTORY_LIMIT, redo: 0 });
    const taken: HistoryEntry[] = [];
    for (let index = 0; index < HISTORY_LIMIT; index += 1) taken.push(takeUndo()!);
    expect(taken.map((entry) => entry.seq)).toEqual(entries.slice(50).map((entry) => entry.seq).reverse());
    expect(takeUndo()).toBeUndefined();
  });

  it('a new edit after an undo throws away the redo, and an undone edit can be redone unchanged', { timeout: TIMEOUT }, () => {
    const first = entryOf(1, 0);
    const second = entryOf(2, 1);
    recordEdit(first);
    recordEdit(second);
    expect(takeUndo()).toBe(second);
    pushRedo(second);
    expect(takeUndo()).toBe(first);
    pushRedo(first);
    expect(takeRedo()).toBe(first);
    pushUndo(first);
    recordEdit(entryOf(3, 2));
    expect(historySize().redo).toBe(0);
    expect(takeUndo()?.seq).toBe(3);
    expect(takeUndo()?.seq).toBe(1);
    expect(takeUndo()).toBeUndefined();
  });

  it(`holds every invariant through sequences that pass the ${HISTORY_LIMIT}-edit limit`, { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...OPERATIONS), { minLength: 1, maxLength: 40 }),
        fc.integer({ min: HISTORY_LIMIT + 1, max: HISTORY_LIMIT + 60 }),
        (tail, records) => {
          const long: Operation[] = [
            ...Array.from({ length: records }, (_, index): Operation => ({ kind: 'record', seq: index % 6 })),
            ...tail,
          ];
          runSequence(long, violations);
        }
      ),
      { numRuns: 12 }
    );
    expect(violations).toEqual([]);
  });
});
