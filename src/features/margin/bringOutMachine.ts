import { assign, fromPromise, setup } from 'xstate';

export interface BringOutInput {
  bring: () => Promise<boolean>;
}

export interface BringOutContext {
  bring: () => Promise<boolean>;
  error: string | null;
}

export type BringOutEvent =
  | { type: 'BRING_OUT' }
  | { type: 'RESET' };

export const bringOutMachine = setup({
  types: { context: {} as BringOutContext, events: {} as BringOutEvent, input: {} as BringOutInput },
  actors: {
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
    failed: { on: { BRING_OUT: { target: 'bringingOut', actions: 'clear' } } },
  },
});
