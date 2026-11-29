import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { HISTORY_LIMIT, HistoryEntry, clearHistory, historySize, pushRedo, pushUndo, recordEdit, takeRedo, takeUndo } from '../../store/history';

type Operation =
  | { kind: 'record'; seq: number }
  | { kind: 'undo' }
  | { kind: 'undo-lost' }
  | { kind: 'undo-failed' }
  | { kind: 'undo-done' }
  | { kind: 'redo' }
  | { kind: 'redo-lost' }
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
  { kind: 'undo-lost' },
  { kind: 'undo-failed' },
  { kind: 'undo-done' },
  { kind: 'redo' },
  { kind: 'redo-lost' },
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

  orderHolds(): boolean {
    for (let index = 1; index < this.undo.length; index += 1) if (this.undo[index - 1].seq > this.undo[index].seq) return false;
    for (let index = 1; index < this.redo.length; index += 1) if (this.redo[index - 1].seq < this.redo[index].seq) return false;
    return true;
  }

  allEntriesDistinct(): boolean {
    const all = [...this.undo, ...this.redo];
    return new Set(all).size === all.length;
  }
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
      case 'undo-lost':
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
      case 'redo-lost':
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
    const size = historySize();
    if (size.undo !== model.undo.length || size.redo !== model.redo.length) {
      violations.push(`size after ${operation.kind}: ${JSON.stringify(sequence)}`);
    }
    if (!model.orderHolds()) violations.push(`order: ${JSON.stringify(sequence)}`);
    if (!model.allEntriesDistinct()) violations.push(`duplicate entry: ${JSON.stringify(sequence)}`);
    if (model.undo.length > HISTORY_LIMIT || model.redo.length > HISTORY_LIMIT) violations.push(`limit: ${JSON.stringify(sequence)}`);
  }
}

beforeEach(() => {
  clearHistory();
});


const TIMEOUT = 30_000;

describe('history invariants', () => {
  it(`every sequence of up to ${MAX_SEQUENCE} operations from the ${OPERATIONS.length} the editor performs keeps the two stacks in step with a plain two-stack model, ${ALL_SEQUENCES.length} sequences in all`, { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const sequence of ALL_SEQUENCES) runSequence(sequence, violations);
    expect(ALL_SEQUENCES.length).toBe(OPERATIONS.length ** 1 + OPERATIONS.length ** 2 + OPERATIONS.length ** 3 + OPERATIONS.length ** 4);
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
});
