import { assign, fromPromise, setup } from 'xstate';

/** What the control needs: one run's work brought out of its place again. */
export interface BringOutInput {
  /** Brings the work out. Resolves true when it came out. */
  bring: () => Promise<boolean>;
}

export interface BringOutContext {
  /** The read itself, kept so the machine always calls the newest one. */
  bring: () => Promise<boolean>;
  /** Why the attempt could not be made at all; the run's own error says why the work stayed. */
  error: string | null;
}

export type BringOutEvent =
  | { type: 'BRING_OUT' }
  /** Another run is opened: the attempt belonged to the one before. */
  | { type: 'RESET' };

/**
 * Bringing a stranded run's work out again: an attempt under way, and the state after one that did
 * not work, which offers the attempt again. The run's record carries the reason the work stayed, so
 * nothing of it is kept here; this is only where the author's attempt is.
 */
export const bringOutMachine = setup({
  types: { context: {} as BringOutContext, events: {} as BringOutEvent, input: {} as BringOutInput },
  actors: {
    /** Provided by the caller: the work is brought out, or it is not. */
    bring: fromPromise<boolean, () => Promise<boolean>>(({ input }) => input()),
  },
  actions: {
    clear: assign({ error: null }),
    recordFailure: assign({
      error: (_args, params: { error: unknown }) =>
        params.error instanceof Error && params.error.message ? params.error.message : 'The work could not be brought out',
    }),
  },
}).createMachine({
  id: 'bringOut',
  context: ({ input }) => ({ bring: input.bring, error: null }),
  initial: 'idle',
  on: {
    // What is on screen belongs to the run that was open; another run starts from idle.
    RESET: { target: '.idle', reenter: true, actions: 'clear' },
  },
  states: {
    idle: { on: { BRING_OUT: { target: 'bringingOut', actions: 'clear' } } },
    bringingOut: {
      invoke: {
        src: 'bring',
        input: ({ context }) => context.bring,
        onDone: [{ guard: ({ event }) => event.output, target: 'idle' }, { target: 'failed' }],
        onError: { target: 'failed', actions: { type: 'recordFailure', params: ({ event }) => ({ error: event.error }) } },
      },
    },
    // The work did not come out. Saying why is the run's to do; here the author is offered another try.
    failed: { on: { BRING_OUT: { target: 'bringingOut', actions: 'clear' } } },
  },
});
