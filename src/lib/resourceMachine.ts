import { assign, fromPromise, setup } from 'xstate';

export interface ResourceInput {
  key: string;
  load: () => Promise<unknown>;
}

export interface ResourceContext {
  key: string;
  load: () => Promise<unknown>;
  data: unknown;
  loaded: boolean;
  error: string | null;
}

export type ResourceEvent = { type: 'RESET'; key: string } | { type: 'REFRESH' };

export function resourceErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The request failed';
}

export const resourceMachine = setup({
  types: { context: {} as ResourceContext, events: {} as ResourceEvent, input: {} as ResourceInput },
  actors: { read: fromPromise<unknown, () => Promise<unknown>>(({ input }) => input()) },
  guards: { loaded: ({ context }) => context.loaded },
}).createMachine({
  id: 'resource',
  context: ({ input }) => ({ key: input.key, load: input.load, data: undefined, loaded: false, error: null }),
  initial: 'loading',
  on: {
    RESET: {
      target: '.loading',
      reenter: true,
      actions: assign({ key: ({ event }) => event.key, data: undefined, loaded: false, error: null }),
    },
    REFRESH: [
      { guard: 'loaded', target: '.refreshing', reenter: true, actions: assign({ error: null }) },
      { target: '.loading', reenter: true, actions: assign({ error: null }) },
    ],
  },
  states: {
    loading: {
      invoke: {
        src: 'read',
        input: ({ context }) => context.load,
        onDone: { target: 'ready', actions: assign({ data: ({ event }) => event.output, loaded: true, error: null }) },
        onError: { target: 'failed', actions: assign({ error: ({ event }) => resourceErrorMessage(event.error) }) },
      },
    },
    refreshing: {
      invoke: {
        src: 'read',
        input: ({ context }) => context.load,
        onDone: { target: 'ready', actions: assign({ data: ({ event }) => event.output, loaded: true, error: null }) },
        onError: { target: 'failed', actions: assign({ error: ({ event }) => resourceErrorMessage(event.error) }) },
      },
    },
    ready: {},
    failed: {},
  },
});
