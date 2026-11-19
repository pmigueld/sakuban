/**
 * The life of one run inside this server.
 *
 * A run's record says only `queued`, `running` or how it ended. In between, the engine has to know
 * more: whether the worktree is made, whether the run has been given a slot, whether the
 * workspace's setup command is running, whether it was asked to stop, whether it is being
 * finalised, whether its check is running. Here that is one machine per run, so there is one place
 * to ask where a run is, and an event that makes no sense in a phase (a cancel once the agent has
 * exited, a second launch) is not handled there and so does nothing.
 *
 *   preparing → waiting ─→ settingUp ─→ starting → running ──→ finishing ─→ checking ─→ ended
 *                  └────────────────────┘           └→ stopping ─┘    └──────────────┘
 *
 * A cancel that arrives while something is still being made or started is a state, not a flag:
 * `preparing.making` and `starting.launching` each have a `cancelling` sibling that remembers it
 * until the run can be ended, or until there is a process to stop.
 *
 * The machine decides and the engine does: everything that touches a process, git or the disk is
 * an action or an actor the engine provides.
 */
import { assertEvent, assign, fromCallback, sendTo, setup, type ActorRefFrom, type SnapshotFrom } from 'xstate';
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
   * continuation is `waiting` in its parent's, and after a restart a run is found `running` or
   * already `exited`.
   */
  from: 'preparing' | 'waiting' | 'running' | 'exited';
  /** Milliseconds between asking the agent to stop and killing it. */
  killGraceMs: number;
  /** Run the workspace's setup command once the run has a slot, before its agent starts. */
  setup?: boolean;
}

/** What the setup or check actor is told while its command runs. */
export type ScriptCommand = { type: 'STOP' };

/** What the setup and check actors are given. */
export interface ScriptInput {
  id: string;
}

export interface LifecycleContext {
  id: string;
  from: LifecycleInput['from'];
  killGraceMs: number;
  setup: boolean;
  /** Why the agent was asked to stop. Set once: a cancel does not relabel a timeout. */
  stopReason: StopReason | null;
  /** Set when the run ended without an agent ever running. */
  unstarted: Unstarted | null;
}

export type LifecycleEvent =
  /** The worktree is made. */
  | { type: 'READY' }
  /** A slot is free: start the agent. */
  | { type: 'LAUNCH' }
  /** The agent's process is running. */
  | { type: 'STARTED' }
  /** The run could not be prepared or started. */
  | { type: 'FAILED'; error: string; endReason?: RunEndReason }
  | { type: 'CANCEL' }
  /** The run has taken longer than it may. */
  | { type: 'TIMEOUT' }
  /** The agent's process is gone. */
  | { type: 'EXITED' }
  /** The record holds how the run ended. `check`: the workspace's check command is to run now. */
  | { type: 'FINISHED'; check?: boolean }
  /** The setup or check command has ended and its result is recorded. */
  | { type: 'SCRIPT_DONE'; passed: boolean; error: string | null };

const CANCELLED: Unstarted = { status: 'cancelled', endReason: 'cancelled', error: null };

export const runLifecycle = setup({
  types: {
    context: {} as LifecycleContext,
    events: {} as LifecycleEvent,
    input: {} as LifecycleInput,
  },
  actors: {
    /**
     * Runs the setup command in the run's worktree and records it; answers with SCRIPT_DONE, and
     * stops the command when told STOP or when the run's lifecycle stops. Provided by the engine.
     */
    setUp: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(() => {}),
    /** The same for the check command, after an agent that succeeded. Provided by the engine. */
    check: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(() => {}),
  },
  actions: {
    /** Starts the agent; answers with STARTED or FAILED. */
    launch: () => {},
    /** Writes into the run's log why it is being stopped. */
    announceStop: () => {},
    /** Asks the agent and everything it started to stop. */
    signalStop: () => {},
    /** Kills what is still running after the grace period. */
    kill: () => {},
    /** Makes the record final, with or without a process to clean up after; answers with FINISHED. */
    finish: () => {},
    failed: assign({
      unstarted: ({ event }): Unstarted => {
        assertEvent(event, 'FAILED');
        return { status: 'failed', endReason: event.endReason ?? 'spawn-failed', error: event.error };
      },
    }),
    cancelled: assign({ unstarted: CANCELLED }),
    setupFailed: assign({
      unstarted: ({ event }): Unstarted => {
        assertEvent(event, 'SCRIPT_DONE');
        return { status: 'failed', endReason: 'setup-failed', error: event.error ?? 'The setup command failed' };
      },
    }),
    stopScript: sendTo('script', { type: 'STOP' } satisfies ScriptCommand),
    stopFor: assign({ stopReason: (_, params: { reason: StopReason }) => params.reason }),
  },
  guards: {
    from: ({ context }, params: { phase: LifecycleInput['from'] }) => context.from === params.phase,
    setupWanted: ({ context }) => context.setup,
    scriptPassed: ({ event }) => event.type === 'SCRIPT_DONE' && event.passed,
    checkWanted: ({ event }) => event.type === 'FINISHED' && event.check === true,
  },
  delays: {
    killGrace: ({ context }) => context.killGraceMs,
  },
}).createMachine({
  id: 'run',
  context: ({ input }) => ({
    id: input.id,
    from: input.from,
    killGraceMs: input.killGraceMs,
    setup: input.setup ?? false,
    stopReason: null,
    unstarted: null,
  }),
  initial: 'taken',
  states: {
    // Only passed through: sends the run to the phase this server found it in.
    taken: {
      always: [
        { guard: { type: 'from', params: { phase: 'waiting' } }, target: 'waiting' },
        { guard: { type: 'from', params: { phase: 'running' } }, target: 'running' },
        { guard: { type: 'from', params: { phase: 'exited' } }, target: 'finishing' },
        { target: 'preparing' },
      ],
    },

    // The record is written and the worktree, and an isolated run's place, are being made. A cancel
    // waits for that to settle, so a run never ends (and so can never be deleted) while git or a
    // volume is still being written.
    preparing: {
      initial: 'making',
      states: {
        making: {
          on: {
            READY: '#run.waiting',
            FAILED: { target: '#run.finishing', actions: 'failed' },
            CANCEL: 'cancelling',
          },
        },
        // The place being made may still be half made when the run ends: the engine removes it.
        cancelling: {
          on: {
            READY: { target: '#run.finishing', actions: 'cancelled' },
            FAILED: { target: '#run.finishing', actions: 'failed' },
          },
        },
      },
    },

    // Ready to start, waiting for one of the slots.
    waiting: {
      on: {
        LAUNCH: [{ guard: 'setupWanted', target: 'settingUp' }, { target: 'starting' }],
        FAILED: { target: 'finishing', actions: 'failed' },
        CANCEL: { target: 'finishing', actions: 'cancelled' },
      },
    },

    // The setup command runs in the worktree, holding the slot. A cancel stops it and waits for it
    // to be gone, so the run never ends while something is still writing into its worktree.
    settingUp: {
      invoke: { id: 'script', src: 'setUp', input: ({ context }) => ({ id: context.id }) },
      initial: 'running',
      states: {
        running: {
          on: {
            CANCEL: 'stopping',
            SCRIPT_DONE: [{ guard: 'scriptPassed', target: '#run.starting' }, { target: '#run.finishing', actions: 'setupFailed' }],
          },
        },
        // Asked to stop: the run ends only once the command is gone.
        stopping: {
          entry: 'stopScript',
          on: { SCRIPT_DONE: { target: '#run.finishing', actions: 'cancelled' } },
        },
      },
    },

    // The agent is being started. There is no process to stop yet, so a cancel is kept in its own
    // state for the moment there is one.
    starting: {
      entry: 'launch',
      initial: 'launching',
      states: {
        launching: {
          on: {
            STARTED: '#run.running',
            FAILED: { target: '#run.finishing', actions: 'failed' },
            CANCEL: 'cancelling',
          },
        },
        cancelling: {
          on: {
            STARTED: { target: '#run.stopping', actions: { type: 'stopFor', params: { reason: 'cancelled' } } },
            FAILED: { target: '#run.finishing', actions: 'failed' },
          },
        },
      },
    },

    running: {
      on: {
        CANCEL: { target: 'stopping', actions: { type: 'stopFor', params: { reason: 'cancelled' } } },
        TIMEOUT: { target: 'stopping', actions: { type: 'stopFor', params: { reason: 'timeout' } } },
        EXITED: 'finishing',
      },
    },

    // Asked to stop. What ignores the request is killed after the grace period.
    stopping: {
      entry: ['announceStop', 'signalStop'],
      after: {
        killGrace: { actions: 'kill' },
      },
      on: {
        EXITED: 'finishing',
      },
    },

    // The engine is writing down how the run ended. Nothing can change that now: a cancel that
    // arrives here does not turn a run that finished by itself into a cancelled one.
    finishing: {
      entry: 'finish',
      on: {
        FINISHED: [{ guard: 'checkWanted', target: 'checking' }, { target: 'ended' }],
      },
    },

    // The run is recorded; the check command runs in its worktree and its result is added to the
    // record. How the run ended does not change. A cancel stops the command and waits for it.
    checking: {
      invoke: { id: 'script', src: 'check', input: ({ context }) => ({ id: context.id }) },
      initial: 'running',
      states: {
        running: {
          on: { CANCEL: 'stopping' },
        },
        stopping: { entry: 'stopScript' },
      },
      on: {
        SCRIPT_DONE: 'ended',
      },
    },

    ended: { type: 'final' },
  },
});

export type Lifecycle = ActorRefFrom<typeof runLifecycle>;
export type LifecycleSnapshot = SnapshotFrom<typeof runLifecycle>;

/** Whether the run has an agent process whose output is being read. */
export function isFollowed(snapshot: LifecycleSnapshot): boolean {
  return snapshot.matches('running') || snapshot.matches('stopping');
}

/**
 * Whether the run counts against the limit on runs in progress: from the moment it is handed a
 * slot until it has been finalised and checked. A run that ends without ever starting its agent
 * holds one only while its setup command runs.
 */
export function holdsSlot(snapshot: LifecycleSnapshot): boolean {
  return (
    snapshot.matches('settingUp') ||
    snapshot.matches('starting') ||
    isFollowed(snapshot) ||
    (snapshot.matches('finishing') && snapshot.context.unstarted === null) ||
    snapshot.matches('checking')
  );
}

/** Timers that never keep the server alive by themselves, as a pending kill must not. */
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
