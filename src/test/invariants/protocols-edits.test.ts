import fc from 'fast-check';
import { describe, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import type { SectionStatus, SpecFileData, WriteFileRequest } from '../../core';
import { hashText } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { redo, setStatus, undo } from '../../store/actions';
import { clearHistory, historySize } from '../../store/history';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ONE = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');
const OTHER = ['# Other <!-- section:id="other" -->', '', 'Elsewhere.'].join('\n');

const REFS = ['01-one#one', '01-one#two', '02-other#other'] as const;
const STATUSES: Array<SectionStatus | null> = ['ready', 'done', null];

type Ref = (typeof REFS)[number];
type Ask = { kind: 'edit'; ref: Ref; status: SectionStatus | null } | { kind: 'undo' } | { kind: 'redo' };

interface Queue {
  release(): void;
}

interface Driven {
  overlap: boolean;
  predictions: boolean[];
  answers: boolean[];
  ghost: Map<string, SectionStatus | null>;
  settled: boolean;
  undoSize: number;
  redoSize: number;
  ghostUndo: number;
  ghostRedo: number;
  notices: number;
  final: Array<SectionStatus | null>;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let queues: Queue[] = [];
let inFlight: Map<string, number> = new Map();
let overlap = false;

function prepare(record: (body: WriteFileRequest) => void): void {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', ONE), file('02-other.md', OTHER)]);
  clearHistory();
  queues = [];
  inFlight = new Map();
  overlap = false;
  mocked(api.writeFile).mockReset();
  mocked(api.writeFile).mockImplementation(
    (body: WriteFileRequest) =>
      new Promise((resolve) => {
        record(body);
        const already = inFlight.get(body.path) ?? 0;
        if (already > 0) overlap = true;
        inFlight.set(body.path, already + 1);
        queues.push({
          release: () => {
            inFlight.set(body.path, (inFlight.get(body.path) ?? 1) - 1);
            resolve({ file: file(body.path, body.content) });
          },
        });
      })
  );
}

async function drive(asks: Ask[], order: number[], record: (body: WriteFileRequest) => void = () => {}): Promise<Driven> {
  prepare(record);
  const ghost = new Map<string, SectionStatus | null>(REFS.map((ref) => [ref, null]));
  const undoStack: Array<{ ref: Ref; before: SectionStatus | null; after: SectionStatus | null }> = [];
  const redoStack: typeof undoStack = [];
  const predictions: Array<{ askIndex: number; predicted: boolean }> = [];
  const pending: Array<{ askIndex: number; promise: Promise<unknown> }> = [];

  asks.forEach((ask, askIndex) => {
    if (ask.kind === 'edit') {
      const before = ghost.get(ask.ref) ?? null;
      pending.push({ askIndex, promise: setStatus(ask.ref, ask.status) });
      if (ask.status === before) return;
      ghost.set(ask.ref, ask.status);
      undoStack.push({ ref: ask.ref, before, after: ask.status });
      redoStack.length = 0;
    } else if (ask.kind === 'undo') {
      predictions.push({ askIndex, predicted: undoStack.length > 0 });
      pending.push({ askIndex, promise: undo() });
      const entry = undoStack.pop();
      if (entry) {
        ghost.set(entry.ref, entry.before);
        redoStack.push(entry);
      }
    } else {
      predictions.push({ askIndex, predicted: redoStack.length > 0 });
      pending.push({ askIndex, promise: redo() });
      const entry = redoStack.pop();
      if (entry) {
        ghost.set(entry.ref, entry.after);
        undoStack.push(entry);
      }
    }
  });

  const done = new Set<number>();
  const answers = new Map<number, boolean>();
  for (const { askIndex, promise } of pending) {
    promise.then(
      (value) => {
        done.add(askIndex);
        answers.set(askIndex, value === true);
      },
      () => {
        done.add(askIndex);
        answers.set(askIndex, false);
      }
    );
  }

  for (let step = 0; step < 400; step++) {
    await settle();
    if (queues.length > 0) {
      const pick = order[step % order.length] % queues.length;
      queues.splice(pick, 1)[0].release();
    }
    if (done.size === asks.length && queues.length === 0) break;
  }
  await Promise.allSettled(pending.map((entry) => entry.promise));

  const sizes = historySize();
  return {
    overlap,
    predictions: predictions.map((entry) => entry.predicted),
    answers: predictions.map((entry) => answers.get(entry.askIndex) === true),
    ghost,
    settled: done.size === asks.length,
    undoSize: sizes.undo,
    redoSize: sizes.redo,
    ghostUndo: undoStack.length,
    ghostRedo: redoStack.length,
    notices: getState().notices.length,
    final: REFS.map((ref) => getState().spec.sectionByRef.get(ref)?.status ?? null),
  };
}

function askValues(): fc.Arbitrary<Ask[]> {
  return fc.array(
    fc.oneof(
      fc.record({ kind: fc.constant('edit' as const), ref: fc.constantFrom(...REFS), status: fc.constantFrom(...STATUSES) }),
      fc.constant({ kind: 'undo' as const }),
      fc.constant({ kind: 'redo' as const })
    ),
    { minLength: 1, maxLength: 6 }
  );
}

const orders = fc.array(fc.nat(), { minLength: 4, maxLength: 4 });

describe('edits, undo and redo under every interleaving', () => {
  it('keep one write to a chapter in flight, and every write starts from the text the chapter already showed', async () => {
    await fc.assert(
      fc.asyncProperty(askValues(), orders, async (asks, order) => {
        const bodies: WriteFileRequest[] = [];
        const run = await drive(asks, order, (body) => bodies.push(body));
        const expected = new Map([
          ['01-one.md', hashText(ONE)],
          ['02-other.md', hashText(OTHER)],
        ]);
        let good = !run.overlap;
        for (const body of bodies) {
          if (body.baseHash !== expected.get(body.path)) good = false;
          expected.set(body.path, hashText(body.content));
        }
        return good;
      }),
      { numRuns: 10 }
    );
  });

  it('take back the edit asked last and put it back, whatever order the writes finish in', async () => {
    await fc.assert(
      fc.asyncProperty(askValues(), orders, async (asks, order) => {
        const run = await drive(asks, order);
        return run.answers.join(',') === run.predictions.join(',') && run.notices === 0 && run.settled;
      }),
      { numRuns: 10 }
    );
  });

  it('leave every section at the status its asks compose, with the history holding exactly the edits asked', async () => {
    await fc.assert(
      fc.asyncProperty(askValues(), orders, async (asks, order) => {
        const run = await drive(asks, order);
        return (
          run.settled &&
          !run.overlap &&
          run.final.join(',') === REFS.map((ref) => run.ghost.get(ref) ?? null).join(',') &&
          run.undoSize === run.ghostUndo &&
          run.redoSize === run.ghostRedo &&
          run.notices === 0
        );
      }),
      { numRuns: 10 }
    );
  });
});
