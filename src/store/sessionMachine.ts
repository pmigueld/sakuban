import { assign, fromCallback, fromPromise, setup } from 'xstate';
import type { AgentInfo, Run, ServerEvent, WorkspaceSnapshot } from '../core';

export type SessionEvent =
  | { type: 'CONNECT' }
  | { type: 'DISCONNECT' }
  | { type: 'LOAD' }
  | { type: 'SYNC_RUNS' }
  | { type: 'STREAM_UP' }
  | { type: 'STREAM_DOWN' }
  | { type: 'SERVER_EVENT'; event: ServerEvent };

interface SessionContext {
  replay: ServerEvent[] | null;
  streamUp: boolean;
  missedEvents: boolean;
  loadAgain: boolean;
}

interface SnapshotParams {
  snapshot: WorkspaceSnapshot;
  replay: ServerEvent[];
  first: boolean;
}

interface RunsParams {
  runs: Run[];
  replay: ServerEvent[];
}

interface AgentsParams {
  agents: AgentInfo[];
}

function serverEvent(event: SessionEvent): ServerEvent {
  if (event.type !== 'SERVER_EVENT') throw new Error(`Expected a SERVER_EVENT, not ${event.type}`);
  return event.event;
}

export const sessionMachine = setup({
  types: {
    context: {} as SessionContext,
    events: {} as SessionEvent,
  },
  actors: {
    stream: fromCallback<SessionEvent>(() => {}),
    fetchSnapshot: fromPromise<WorkspaceSnapshot>(() => Promise.reject(new Error('No snapshot reader was provided'))),
    fetchRuns: fromPromise<Run[]>(() => Promise.reject(new Error('No runs reader was provided'))),
    fetchAgents: fromPromise<AgentInfo[]>(() => Promise.reject(new Error('No agents reader was provided'))),
  },
  actions: {
    applyEvent: (_args, _params: { event: ServerEvent }) => {},
    applySnapshot: (_args, _params: SnapshotParams) => {},
    applyRuns: (_args, _params: RunsParams) => {},
    runsUnread: (_args, _params: { error: unknown }) => {},
    discoveringAgents: () => {},
    noAgents: () => {},
    agentLookupFailed: (_args, _params: { error: unknown }) => {},
    applyAgents: (_args, _params: AgentsParams) => {},
    showOpening: () => {},
    showFailed: (_args, _params: { error: unknown }) => {},
    showConnected: (_args, _params: { connected: boolean }) => {},

    beginRequest: assign({
      replay: () => [],
      loadAgain: false,
      missedEvents: ({ context }) => (context.streamUp ? false : context.missedEvents),
    }),
    rememberEvent: assign({
      replay: ({ context, event }) => (context.replay === null || serverEvent(event).type === 'run-event' ? context.replay : [...context.replay, serverEvent(event)]),
    }),
    forgetReplay: assign({ replay: null }),
    forgetLoad: assign({ loadAgain: false }),
    beginSync: assign({ replay: () => [] }),
    loadAgain: assign({ loadAgain: true }),
    streamUp: assign({ streamUp: true }),
    streamDown: assign({ streamUp: false }),
    missedEvent: assign({ missedEvents: true }),
  },
  guards: {
    needsRefresh: ({ context }) => context.loadAgain || (context.missedEvents && context.streamUp),
  },
}).createMachine({
  id: 'session',
  type: 'parallel',
  context: () => ({ replay: null, streamUp: false, missedEvents: false, loadAgain: false }),
  states: {
    stream: {
      initial: 'off',
      states: {
        off: {
          on: { CONNECT: 'on' },
        },
        on: {
          initial: 'connecting',
          invoke: { src: 'stream' },
          on: { DISCONNECT: 'off' },
          states: {
            connecting: {
              on: { STREAM_UP: 'up' },
            },
            up: {
              entry: ['streamUp', { type: 'showConnected', params: { connected: true } }],
              exit: ['streamDown', 'missedEvent', { type: 'showConnected', params: { connected: false } }],
              on: { STREAM_DOWN: 'down' },
            },
            down: {
              on: { STREAM_UP: 'up' },
            },
          },
        },
      },
    },
    workspace: {
      initial: 'idle',
      on: {
        SERVER_EVENT: {
          actions: [
            { type: 'applyEvent', params: ({ event }) => ({ event: serverEvent(event) }) },
            'rememberEvent',
          ],
        },
      },
      states: {
        idle: {
          on: { LOAD: 'opening' },
        },
        opening: {
          entry: ['showOpening', 'beginRequest'],
          invoke: {
            src: 'fetchSnapshot',
            onDone: {
              target: 'ready',
              actions: {
                type: 'applySnapshot',
                params: ({ context, event }) => ({ snapshot: event.output, replay: context.replay ?? [], first: true }),
              },
            },
            onError: {
              target: 'failed',
              actions: { type: 'showFailed', params: ({ event }) => ({ error: event.error }) },
            },
          },
          on: { LOAD: { actions: 'loadAgain' } },
        },
        failed: {
          entry: ['forgetReplay', 'forgetLoad'],
          on: { LOAD: 'opening', STREAM_UP: 'opening' },
        },
        ready: {
          initial: 'syncing',
          states: {
            syncing: {
              type: 'parallel',
              entry: 'beginSync',
              onDone: 'settled',
              on: {
                LOAD: 'refreshing',
                SYNC_RUNS: { target: 'syncing', reenter: true },
              },
              states: {
                runs: {
                  initial: 'pending',
                  states: {
                    pending: {
                      invoke: {
                        src: 'fetchRuns',
                        onDone: {
                          target: 'done',
                          actions: {
                            type: 'applyRuns',
                            params: ({ context, event }) => ({ runs: event.output, replay: context.replay ?? [] }),
                          },
                        },
                        onError: { target: 'done', actions: { type: 'runsUnread', params: ({ event }) => ({ error: event.error }) } },
                      },
                    },
                    done: { type: 'final' },
                  },
                },
                agents: {
                  initial: 'pending',
                  states: {
                    pending: {
                      entry: 'discoveringAgents',
                      invoke: {
                        src: 'fetchAgents',
                        onDone: [
                          { guard: ({ event }) => event.output.length === 0, target: 'empty' },
                          {
                            target: 'found',
                            actions: { type: 'applyAgents', params: ({ event }) => ({ agents: event.output }) },
                          },
                        ],
                        onError: {
                          target: 'failed',
                          actions: { type: 'agentLookupFailed', params: ({ event }) => ({ error: event.error }) },
                        },
                      },
                    },
                    found: { type: 'final' },
                    empty: { type: 'final', entry: 'noAgents' },
                    failed: { type: 'final' },
                  },
                },
              },
            },
            settled: {
              entry: 'forgetReplay',
              always: { guard: 'needsRefresh', target: 'refreshing' },
              on: {
                LOAD: 'refreshing',
                SYNC_RUNS: 'syncing',
              },
            },
            refreshing: {
              entry: 'beginRequest',
              invoke: {
                src: 'fetchSnapshot',
                onDone: {
                  target: 'syncing',
                  actions: {
                    type: 'applySnapshot',
                    params: ({ context, event }) => ({ snapshot: event.output, replay: context.replay ?? [], first: false }),
                  },
                },
                onError: 'settled',
              },
              on: { LOAD: { actions: 'loadAgain' } },
            },
          },
        },
      },
    },
  },
});
