// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { afterHistoryTurns, takeHistoryTurn } from '../../store/history';

interface Gate {
  turn(id: number): Promise<unknown>;
  edit(id: number): Promise<unknown>;
}

function countedGate(log: string[]): Gate {
  let turns: Promise<unknown> = Promise.resolve();
  let asked = 0;
  let done = 0;
  const waiting: Array<{ waitFor: number; admit: () => void }> = [];
  return {
    turn(id) {
      asked += 1;
      const next = turns
        .then(() => log.push(`turn ${id}`))
        .finally(() => {
          done += 1;
          while (waiting.length > 0 && waiting[0].waitFor <= done) waiting.shift()!.admit();
        });
      turns = next.catch(() => undefined);
      return next;
    },
    edit(id) {
      if (done < asked) {
        const waitFor = asked;
        return new Promise<void>((resolve) =>
          waiting.push({
            waitFor,
            admit: () => {
              log.push(`edit ${id}`);
              resolve();
            },
          })
        );
      }
      log.push(`edit ${id}`);
      return Promise.resolve();
    },
  };
}

function chainedGate(log: string[]): Gate {
  return {
    turn: (id) => takeHistoryTurn(async () => void log.push(`turn ${id}`)),
    edit: (id) => afterHistoryTurns(async () => void log.push(`edit ${id}`)),
  };
}

interface Op {
  kind: 'turn' | 'edit' | 'settle';
  id: number;
}

const opArbitrary: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom<Op['kind']>('turn', 'edit', 'settle'),
  id: fc.nat({ max: 5 }),
});

async function record(gate: Gate, ops: readonly Op[], log: string[]): Promise<void> {
  const running: Array<Promise<unknown>> = [];
  for (const op of ops) {
    if (op.kind === 'turn') running.push(gate.turn(op.id));
    else if (op.kind === 'edit') running.push(gate.edit(op.id));
    else await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await Promise.all(running);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(log.length).toBe(ops.filter((op) => op.kind !== 'settle').length);
}

describe('an edit and an undo take their turns in the same order whether the turn is counted or chained', () => {
  it('admits every edit and turn in the same order as the counters did, for any sequence of asking and waiting', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArbitrary, { minLength: 1, maxLength: 8 }), async (ops) => {
        const counted: string[] = [];
        const chained: string[] = [];
        await record(countedGate(counted), ops, counted);
        await record(chainedGate(chained), ops, chained);
        expect(chained).toEqual(counted);
      }),
      { numRuns: 80 }
    );
  });
});
