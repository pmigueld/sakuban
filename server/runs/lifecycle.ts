/**
 * The life of one run inside this server.
 *
 * A run's record says only `queued`, `running` or how it ended. In between, the engine has to know
 * more: whether the worktree is made, whether the run has been given a slot, whether it was asked
 * to stop, whether it is being finalised. Here that is one machine per run, so there is one place
 * to ask where a run is, and an event that makes no sense in a phase (a cancel once the agent has
 * exited, a second launch) is not handled there and so does nothing.
 *
 *   preparing → waiting → starting → running ──→ finishing → ended
 *                                       └→ stopping ─┘
 *
 * The machine decides and the engine does: everything that touches a process, git or the disk is
 * an action or an actor the engine provides.
 *
 * Once a run has an agent, its lifecycle outlives the server. The engine keeps the machine's
 * persisted snapshot beside the run, and the next server restores it: a run that was being
 * stopped is still being stopped, for the reason it was, with its kill and its time limit falling
 * due when they would have. Restoring runs no entry action again, and restarts only the work of
 * `finishing`. That is why a lifecycle is kept and restored only while its run has an agent
 * (`running`, `stopping`, or `finishing` after one): in any other phase a restored run would start
 * its agent a second time, or wait for an answer that no longer comes.
 */
import { createAsyncLogic, setup, types, type Actor, type ActorOptions, type ActorRefFrom, type SnapshotFrom } from 'xstate-v6';
import { restoreActor, snapshotSchema } from 'xstate-v6/persist';
import type { RunEndReason, RunStatus } from '../../src/core/types.ts';

export type StopReason = 'cancelled' | 'timeout';

/** How a run that never had a process ended. */
export interface Unstarted {
  status: Extract<RunStatus, 'failed' | 'cancelled'>;
  endReason: RunEndReason;
  error: string | null;
}

export interface LifecycleInput {
  id: string;
  /**
   * Where the run is when this server takes it up: a new run has its worktree `preparing`, a
   * continuation is `waiting` in its parent's, and after a restart a run that has no lifecycle to
   * restore is found `running` or already `exited`.
   */
  from: 'preparing' | 'waiting' | 'running' | 'exited';
  /** Milliseconds between asking the agent to stop and killing it. */
  killGraceMs: number;
  /** Milliseconds the agent may run before it is stopped. */
  timeLimitMs: number;
}

export interface LifecycleContext {
  id: string;
  from: LifecycleInput['from'];
  killGraceMs: number;
  timeLimitMs: number;
  /** Why the agent was asked to stop. Set once: a cancel does not relabel a timeout. */
  stopReason: StopReason | null;
  /** A cancel that arrived while the run could not be stopped yet. */
  cancelRequested: boolean;
  /** Set when the run ended without an agent ever running. */
  unstarted: Unstarted | null;
}

/** What making a run's record final is given. */
export interface FinishInput {
  id: string;
  stopReason: StopReason | null;
  unstarted: Unstarted | null;
}

const CANCELLED: Unstarted = { status: 'cancelled', endReason: 'cancelled', error: null };

export const runLifecycle = setup({
  schemas: {
    context: types<LifecycleContext>(),
    input: types<LifecycleInput>(),
    events: {
      /** The worktree is made. */
      READY: types<{}>(),
      /** A slot is free: start the agent. */
      LAUNCH: types<{}>(),
      /** The agent's process is running. */
      STARTED: types<{}>(),
      /** The run could not be prepared or started. */
      FAILED: types<{ error: string; endReason?: RunEndReason }>(),
      CANCEL: types<{}>(),
      /** The agent's process is gone. */
      EXITED: types<{}>(),
    },
  },
  // A run is only ever stopped for a reason: every way into `stopping` has to give one.
  states: {
    stopping: { schemas: { context: types<{ stopReason: StopReason }>() } },
  },
  // Placeholders: the engine provides the real ones. This file touches no process, git or disk.
  actions: {
    /** Starts the agent; answers with STARTED or FAILED. */
    launch: (_id: string) => {},
    /** Writes into the run's log why it is being stopped. */
    announceStop: (_stop: { id: string; reason: StopReason }) => {},
    /** Asks the agent and everything it started to stop. */
    signalStop: (_id: string) => {},
    /** Kills what is still running after the grace period. */
    kill: (_id: string) => {},
  },
  actors: {
    /** Makes the record final, with or without a process to clean up after. */
    finish: createAsyncLogic({
      schemas: { input: types<FinishInput>() },
      run: async (): Promise<void> => {
        throw new Error('No finish was provided');
      },
    }),
  },
  delays: {
    killGrace: ({ context }) => context.killGraceMs,
  },
}).createMachine({
  id: 'run',
  version: '1',
  context: ({ input }) => ({
    id: input.id,
    from: input.from,
    killGraceMs: input.killGraceMs,
    timeLimitMs: input.timeLimitMs,
    stopReason: null,
    cancelRequested: false,
    unstarted: null,
  }),
  initial: 'taken',
  states: {
    // Never rested in: sends the run to the phase this server found it in.
    taken: {
      type: 'choice',
      choice: ({ context }) => {
        if (context.from === 'waiting') return { target: 'waiting' };
        if (context.from === 'running') return { target: 'running' };
        if (context.from === 'exited') return { target: 'finishing' };
        return { target: 'preparing' };
      },
    },

    // The record is written and the worktree is being made. A cancel waits for that to settle, so
    // a run never ends (and so can never be deleted) while git is still creating its worktree.
    preparing: {
      on: {
        READY: ({ context }) =>
          context.cancelRequested ? { target: 'finishing', context: { unstarted: CANCELLED } } : { target: 'waiting' },
        FAILED: ({ event }) => ({ target: 'finishing', context: { unstarted: failed(event) } }),
        CANCEL: () => ({ context: { cancelRequested: true } }),
      },
    },

    // Ready to start, waiting for one of the slots.
    waiting: {
      on: {
        LAUNCH: { target: 'starting' },
        FAILED: ({ event }) => ({ target: 'finishing', context: { unstarted: failed(event) } }),
        CANCEL: { target: 'finishing', context: { unstarted: CANCELLED } },
      },
    },

    // The agent is being started. There is no process to stop yet, so a cancel is kept for the
    // moment there is one.
    starting: {
      entry: ({ context, actions }, enq) => {
        enq(actions.launch, context.id);
      },
      on: {
        STARTED: ({ context }) =>
          context.cancelRequested ? { target: 'stopping', context: { stopReason: 'cancelled' } } : { target: 'running' },
        FAILED: ({ event }) => ({ target: 'finishing', context: { unstarted: failed(event) } }),
        CANCEL: () => ({ context: { cancelRequested: true } }),
      },
    },

    // The time limit is a deadline on this phase. It is part of the snapshot, so a restored run is
    // stopped when it would have been, not a whole time limit after the restart.
    running: {
      timeout: ({ context }) => context.timeLimitMs,
      onTimeout: { target: 'stopping', context: { stopReason: 'timeout' } },
      on: {
        CANCEL: { target: 'stopping', context: { stopReason: 'cancelled' } },
        EXITED: { target: 'finishing' },
      },
    },

    // Asked to stop. What ignores the request is killed after the grace period.
    stopping: {
      entry: ({ context, actions }, enq) => {
        enq(actions.announceStop, { id: context.id, reason: context.stopReason });
        enq(actions.signalStop, context.id);
      },
      after: {
        killGrace: ({ context, actions }, enq) => {
          enq(actions.kill, context.id);
        },
      },
      on: {
        EXITED: { target: 'finishing' },
      },
    },

    // The engine is writing down how the run ended. Nothing can change that now: a cancel that
    // arrives here does not turn a run that finished by itself into a cancelled one. A failure to
    // write it down is the engine's to report; the run is over either way.
    finishing: {
      invoke: {
        src: 'finish',
        input: ({ context }) => ({ id: context.id, stopReason: context.stopReason, unstarted: context.unstarted }),
        onDone: { target: 'ended' },
        onError: { target: 'ended' },
      },
    },

    ended: { type: 'final' },
  },
});

function failed(event: { error: string; endReason?: RunEndReason }): Unstarted {
  return { status: 'failed', endReason: event.endReason ?? 'spawn-failed', error: event.error };
}

export type Lifecycle = ActorRefFrom<typeof runLifecycle>;
export type LifecycleSnapshot = SnapshotFrom<typeof runLifecycle>;
export type LifecycleEvent = Parameters<Lifecycle['send']>[0];

/** Whether the run has an agent process whose output is being read. */
export function isFollowed(snapshot: LifecycleSnapshot): boolean {
  return snapshot.matches('running') || snapshot.matches('stopping');
}

/** Whether the run has an agent process, or is being finalised after one. Only then is its lifecycle kept. */
export function hasAgent(snapshot: LifecycleSnapshot): boolean {
  return isFollowed(snapshot) || (snapshot.matches('finishing') && snapshot.context.unstarted === null);
}

/**
 * Whether the run counts against the limit on runs in progress: from the moment it is handed a
 * slot until it has been finalised. A run that ends without ever starting never held one.
 */
export function holdsSlot(snapshot: LifecycleSnapshot): boolean {
  return snapshot.matches('starting') || hasAgent(snapshot);
}

/** Whether a restored lifecycle can carry on: it is active, it is this run's, and the run has an agent. */
export function canCarryOn(snapshot: LifecycleSnapshot, id: string): boolean {
  return snapshot.status === 'active' && snapshot.context.id === id && hasAgent(snapshot);
}

const KEPT = snapshotSchema(runLifecycle)['~standard'];

/**
 * Restores the lifecycle kept for run `id`, as `machine` (the lifecycle with the engine's effects),
 * or null when what was kept cannot be carried on: it does not fit the machine's states, it was
 * kept by another version of the machine, it is another run's, or the run had no agent.
 *
 * Timers keep their deadlines only under the wall clock, a `clock` without `now()`: under any other
 * clock XState restarts each one with its whole delay.
 */
export async function restoreLifecycle(
  machine: typeof runLifecycle,
  kept: unknown,
  id: string,
  clock: ActorOptions<typeof runLifecycle>['clock']
): Promise<Actor<typeof runLifecycle> | null> {
  if (kept === null || kept === undefined) return null;
  const checked = await KEPT.validate(kept);
  if (checked.issues) return null;
  // Another version of the machine is refused by restoring itself: the actor is in error.
  const actor = restoreActor(machine, checked.value, { clock });
  return canCarryOn(actor.getSnapshot(), id) ? actor : null;
}

/**
 * Timers that never keep the server alive by themselves, as a pending kill must not. It has no
 * `now()` on purpose: XState keeps a timer's deadline across a restore only under the wall clock.
 */
export const quietClock = {
  setTimeout(fn: (...args: unknown[]) => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return timer;
  },
  clearTimeout(timer: NodeJS.Timeout): void {
    clearTimeout(timer);
  },
};
