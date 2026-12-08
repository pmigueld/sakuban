import { createActor, type ActorRefFrom } from 'xstate';
import fc from 'fast-check';
import { describe, expect, it } from 'bun:test';
import { bringOutMachine } from '../../features/margin/bringOutMachine';

type Actor = ActorRefFrom<typeof bringOutMachine>;

function actorWith(outcomes: Array<{ ok: true } | { ok: false; error: string }>): { actor: Actor; calls: () => number } {
  let calls = 0;
  const actor = createActor(bringOutMachine, {
    input: {
      bring: async () => {
        const outcome = outcomes[Math.min(calls, outcomes.length - 1)];
        calls++;
        if (!outcome.ok) throw new Error(outcome.error);
        return true;
      },
    },
  });
  actor.start();
  return { actor, calls: () => calls };
}

async function settled(actor: Actor): Promise<void> {
  const deadline = Date.now() + 500;
  while (actor.getSnapshot().matches('bringingOut') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('a server waits for its places, and stranded work can come out again (7d596ca)', () => {
  it('makes one request however many times Bring the work out is clicked while it is out', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const clicks of [1, 2, 3]) {
          for (const succeeds of [false, true]) {
            const outcomes = Array.from({ length: clicks }, () => (succeeds ? { ok: true as const } : { ok: false as const, error: 'the daemon said no' }));
            const { actor, calls } = actorWith(outcomes);
            for (let i = 0; i < clicks; i++) actor.send({ type: 'BRING_OUT' });
            await settled(actor);
            expect(calls()).toBe(1);
            if (succeeds) {
              expect(actor.getSnapshot().matches('idle')).toBe(true);
              expect(actor.getSnapshot().context.error).toBeNull();
            } else {
              expect(actor.getSnapshot().matches('failed')).toBe(true);
              expect(actor.getSnapshot().context.error).toBe('the daemon said no');
            }
            actor.stop();
          }
        }
      }),
      { numRuns: 1 }
    );
  });

  it('shows the reason a bring-out failed and lets the author try again', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z ]{3,40}$/), async (reason) => {
        const outcomes = [
          { ok: false as const, error: reason },
          { ok: true as const },
        ];
        const { actor, calls } = actorWith(outcomes);
        actor.send({ type: 'BRING_OUT' });
        await settled(actor);
        expect(actor.getSnapshot().matches('failed')).toBe(true);
        expect(actor.getSnapshot().context.error).toBe(reason);
        actor.send({ type: 'BRING_OUT' });
        expect(actor.getSnapshot().matches('bringingOut')).toBe(true);
        expect(actor.getSnapshot().context.error).toBeNull();
        await settled(actor);
        expect(actor.getSnapshot().matches('idle')).toBe(true);
        expect(calls()).toBe(2);
        actor.stop();
      }),
      { numRuns: 3 }
    );
  });

  it('goes back to idle, with nothing to say, when it is reset from any phase', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const extraClicks of [0, 1, 2]) {
          for (const resetWhileOut of [false, true]) {
            const outcomes = Array.from({ length: 2 + extraClicks }, () => ({ ok: false as const, error: 'still stuck' }));
            const { actor } = actorWith(outcomes);
            for (let i = 0; i < extraClicks; i++) actor.send({ type: 'BRING_OUT' });
            if (resetWhileOut) {
              actor.send({ type: 'BRING_OUT' });
              actor.send({ type: 'RESET' });
            } else {
              await settled(actor);
              actor.send({ type: 'RESET' });
            }
            expect(actor.getSnapshot().matches('idle')).toBe(true);
            expect(actor.getSnapshot().context.error).toBeNull();
            await settled(actor);
            expect(actor.getSnapshot().matches('idle')).toBe(true);
            actor.stop();
          }
        }
      }),
      { numRuns: 1 }
    );
  });
});
