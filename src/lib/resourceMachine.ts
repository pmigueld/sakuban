import { assign, fromPromise, setup } from 'xstate';

export interface ResourceInput {
  key: string;
  /** Reads the resource. Called again for every reset and refresh. */
  load: () => Promise<unknown>;
}

export interface ResourceContext {
  /** Which resource `data` and `error` belong to. */
  key: string;
  load: () => Promise<unknown>;
  /** The last value read, kept on screen while it is read again. */
  data: unknown;
  loaded: boolean;
  error: string | null;
}

export type ResourceEvent = { type: 'RESET'; key: string } | { type: 'REFRESH' };

/** What to show for a read that failed. */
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
    // A different resource: nothing that belonged to the old one may stay on screen.
    RESET: {
      target: '.loading',
      reenter: true,
      actions: assign({ key: ({ event }) => event.key, data: undefined, loaded: false, error: null }),
    },
    // The same resource may have changed: read it again, but only drop the old value if there is none worth keeping.
    REFRESH: [
      { guard: 'loaded', target: '.refreshing', reenter: true },
      { target: '.loading', reenter: true },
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
        // A failed refresh keeps `data`: what was shown is still the last thing that was read.
        onError: { target: 'failed', actions: assign({ error: ({ event }) => resourceErrorMessage(event.error) }) },
      },
    },
    ready: {},
    failed: {},
  },
});
