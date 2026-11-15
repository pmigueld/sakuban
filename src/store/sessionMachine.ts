import { assign, fromCallback, fromPromise, setup } from 'xstate';
import type { AgentInfo, Run, ServerEvent, WorkspaceSnapshot } from '../core';

/**
 * The client's connection to the server: following the event stream, opening the workspace, and
 * re-reading the runs and agents. A request and the events it overlaps are ordered by applying the
 * events seen since the request was sent again on top of its answer: every event carries the whole
 * new value, so the answer ends up as the newest state whichever of the two was newer.
 */
export type SessionEvent =
  | { type: 'CONNECT' }
  | { type: 'DISCONNECT' }
  | { type: 'LOAD' }
  | { type: 'SYNC_RUNS' }
  | { type: 'STREAM_UP' }
  | { type: 'STREAM_DOWN' }
  | { type: 'SERVER_EVENT'; event: ServerEvent };

export interface SessionContext {
  /** Events seen since the request now under way was sent, to be applied again on top of its answer. null while nothing is under way. */
  replay: ServerEvent[] | null;
  streamUp: boolean;
  /** The stream stopped after it had been up, so events may have been missed since the last snapshot. */
  missedEvents: boolean;
  /** A load was asked for while one was under way. */
  loadAgain: boolean;
}

export interface SnapshotParams {
  snapshot: WorkspaceSnapshot;
  replay: ServerEvent[];
  first: boolean;
}

export interface RunsParams {
  runs: Run[];
  replay: ServerEvent[];
}

export interface AgentsParams {
  agents: AgentInfo[];
}

/** The server event carried by a SERVER_EVENT: the workspace region handles only those. */
function serverEvent(event: SessionEvent): ServerEvent {
  if (event.type !== 'SERVER_EVENT') throw new Error(`Expected a SERVER_EVENT, not ${event.type}`);
  return event.event;
}

export const sessionMachine = setup({
  types: {
    context: {} as SessionContext,
    events: {} as SessionEvent,
  },
  // Placeholders: the caller provides the real stream and reads. This file knows nothing of the store or the api client.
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
    applyAgents: (_args, _params: AgentsParams) => {},
    showOpening: () => {},
    showFailed: (_args, _params: { error: unknown }) => {},
    showConnected: (_args, _params: { connected: boolean }) => {},

    /** A request begins: the events from here on are the ones its answer may not know about yet. */
    beginRequest: assign({
      replay: () => [],
      loadAgain: false,
      // A snapshot asked for while the stream is down cannot make up for what the stream missed.
      missedEvents: ({ context }) => (context.streamUp ? false : context.missedEvents),
    }),
    rememberEvent: assign({
      replay: ({ context, event }) => (context.replay === null ? null : [...context.replay, serverEvent(event)]),
    }),
    forgetReplay: assign({ replay: null }),
    beginSync: assign({ replay: () => [] }),
    loadAgain: assign({ loadAgain: true }),
    streamUp: assign({ streamUp: true }),
    streamDown: assign({ streamUp: false }),
    missedEvent: assign({ missedEvents: true }),
  },
  guards: {
    /** A snapshot is owed: a load asked for while one was under way, or events missed while the stream was down. */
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
            // However the stream stops being up, by a drop or by being closed, what the server
            // sends from then on is missed.
            up: {
              entry: ['streamUp', { type: 'showConnected', params: { connected: true } }],
              exit: ['streamDown', 'missedEvent', { type: 'showConnected', params: { connected: false } }],
              on: { STREAM_DOWN: 'down' },
            },
            // The browser reports every failed reconnect attempt, so only the first drop is news.
            down: {
              on: { STREAM_UP: 'up' },
            },
          },
        },
      },
    },
    workspace: {
      initial: 'idle',
      // Handled here and nowhere else: in a parallel machine a handler on the root, or in both regions, would apply every event twice.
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
          // Nothing is under way, and the read that follows is newer than what the stream has sent since.
          entry: 'forgetReplay',
          // The stream coming back up is the one sign that the server is reachable again.
          on: { LOAD: 'opening', STREAM_UP: 'opening' },
        },
        ready: {
          initial: 'syncing',
          states: {
            syncing: {
              type: 'parallel',
              // The runs are asked for now, so their answer knows everything the stream sent before:
              // only events from here on go on top of it. An older one laid over the answer would
              // undo it, and if the stream has dropped since, nothing would set that right.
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
                        // A failed read keeps the list on screen.
                        onError: 'done',
                      },
                    },
                    done: { type: 'final' },
                  },
                },
                agents: {
                  initial: 'pending',
                  states: {
                    pending: {
                      invoke: {
                        src: 'fetchAgents',
                        onDone: {
                          target: 'done',
                          actions: { type: 'applyAgents', params: ({ event }) => ({ agents: event.output }) },
                        },
                        onError: 'done',
                      },
                    },
                    done: { type: 'final' },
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
            // A later snapshot: the page stays as it is until the answer arrives.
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
