import { fromPromise, setup } from 'xstate';
import type { RunScope, RunTarget } from '../../core';

type Launch = { ref: string; scope: RunScope; targets: RunTarget[] };

export const runLaunchMachine = setup({
  types: { events: {} as { type: 'START'; launch: Launch } },
  actors: {
    start: fromPromise<boolean, Launch>(async () => false),
  },
}).createMachine({
  id: 'runLaunch',
  initial: 'idle',
  states: {
    idle: { on: { START: 'starting' } },
    starting: {
      invoke: {
        src: 'start',
        input: ({ event }) => event.launch,
        onDone: 'idle',
        onError: 'idle',
      },
    },
  },
});
