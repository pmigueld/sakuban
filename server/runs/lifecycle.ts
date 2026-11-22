import { assertEvent, assign, fromCallback, sendTo, setup, type ActorRefFrom, type SnapshotFrom } from 'xstate';
import type { RunEndReason, RunStatus } from '../../src/core/types.ts';

export type StopReason = 'cancelled' | 'timeout';

export interface Unstarted {
  status: Extract<RunStatus, 'failed' | 'cancelled'>;
  endReason: RunEndReason;
  error: string | null;
}

export interface LifecycleInput {
  id: string;
  from: 'preparing' | 'waiting' | 'running' | 'exited';
  killGraceMs: number;
  setup?: boolean;
}

export type ScriptCommand = { type: 'STOP' };

export interface ScriptInput {
  id: string;
}

export interface LifecycleContext {
  id: string;
  from: LifecycleInput['from'];
  killGraceMs: number;
  setup: boolean;
  stopReason: StopReason | null;
  unstarted: Unstarted | null;
}

export type LifecycleEvent =
  | { type: 'READY' }
  | { type: 'LAUNCH' }
  | { type: 'STARTED' }
  | { type: 'FAILED'; error: string; endReason?: RunEndReason }
  | { type: 'CANCEL' }
  | { type: 'TIMEOUT' }
  | { type: 'EXITED' }
  | { type: 'FINISHED'; check?: boolean }
  | { type: 'SCRIPT_DONE'; passed: boolean; error: string | null };

const CANCELLED: Unstarted = { status: 'cancelled', endReason: 'cancelled', error: null };

export const runLifecycle = setup({
  types: {
    context: {} as LifecycleContext,
    events: {} as LifecycleEvent,
    input: {} as LifecycleInput,
  },
  actors: {
    setUp: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(() => {}),
    check: fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(() => {}),
  },
  actions: {
    launch: () => {},
    announceStop: () => {},
    signalStop: () => {},
    kill: () => {},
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
    taken: {
      always: [
        { guard: { type: 'from', params: { phase: 'waiting' } }, target: 'waiting' },
        { guard: { type: 'from', params: { phase: 'running' } }, target: 'running' },
        { guard: { type: 'from', params: { phase: 'exited' } }, target: 'finishing' },
        { target: 'preparing' },
      ],
    },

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
        cancelling: {
          on: {
            READY: { target: '#run.finishing', actions: 'cancelled' },
            FAILED: { target: '#run.finishing', actions: 'failed' },
          },
        },
      },
    },

    waiting: {
      on: {
        LAUNCH: [{ guard: 'setupWanted', target: 'settingUp' }, { target: 'starting' }],
        FAILED: { target: 'finishing', actions: 'failed' },
        CANCEL: { target: 'finishing', actions: 'cancelled' },
      },
    },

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
        stopping: {
          entry: 'stopScript',
          on: { SCRIPT_DONE: { target: '#run.finishing', actions: 'cancelled' } },
        },
      },
    },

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

    stopping: {
      entry: ['announceStop', 'signalStop'],
      after: {
        killGrace: { actions: 'kill' },
      },
      on: {
        EXITED: 'finishing',
      },
    },

    finishing: {
      entry: 'finish',
      on: {
        FINISHED: [{ guard: 'checkWanted', target: 'checking' }, { target: 'ended' }],
      },
    },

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

export function isFollowed(snapshot: LifecycleSnapshot): boolean {
  return snapshot.matches('running') || snapshot.matches('stopping');
}

export function holdsSlot(snapshot: LifecycleSnapshot): boolean {
  return (
    snapshot.matches('settingUp') ||
    snapshot.matches('starting') ||
    isFollowed(snapshot) ||
    (snapshot.matches('finishing') && snapshot.context.unstarted === null) ||
    snapshot.matches('checking')
  );
}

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
