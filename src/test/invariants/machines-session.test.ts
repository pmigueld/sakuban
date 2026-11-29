// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback, fromPromise } from 'xstate';
import { sessionMachine } from '../../store/sessionMachine';
import type { AgentInfo, Run, WorkspaceSnapshot } from '../../core';
import {
  breaches,
  edgeBreaches,
  eventTypesWithoutEdges,
  hasState,
  serialize,
  walkMachine,
  type WalkSnapshot,
} from './machineWalk';

const snapshot = {
  files: [],
  name: 'sakuban',
  root: '/work',
  specDir: 'spec',
  git: null,
  runs: { available: true },
  runMode: 'local',
};

const machine = sessionMachine.provide({
  actors: {
    stream: fromCallback(() => {}),
    fetchSnapshot: fromPromise<WorkspaceSnapshot>(() => new Promise(() => {})),
    fetchRuns: fromPromise<Run[]>(() => new Promise(() => {})),
    fetchAgents: fromPromise<AgentInfo[]>(() => new Promise(() => {})),
  },
  actions: {
    applyEvent: () => {},
    applySnapshot: () => {},
    applyRuns: () => {},
    runsUnread: () => {},
    discoveringAgents: () => {},
    noAgents: () => {},
    agentLookupFailed: () => {},
    applyAgents: () => {},
    showOpening: () => {},
    showFailed: () => {},
    showConnected: () => {},
  },
});

const serverEvents = [
  { type: 'hello' },
  { type: 'run', run: { id: 'r' } },
  { type: 'run-removed', id: 'r' },
  { type: 'files', changed: [], removed: [], git: null },
];

const walk = walkMachine({
  machine,
  events: [
    { type: 'CONNECT' },
    { type: 'DISCONNECT' },
    { type: 'LOAD' },
    { type: 'SYNC_RUNS' },
    { type: 'STREAM_UP' },
    { type: 'STREAM_DOWN' },
    ...serverEvents.map((event) => ({ type: 'SERVER_EVENT', event })),
  ],
  replies: {
    fetchSnapshot: { done: [snapshot], error: [new Error('The server is down')] },
    fetchRuns: { done: [[], [{ id: 'r' }]], error: [new Error('The runs could not be read')] },
    fetchAgents: { done: [[], [{ id: 'agent' }]], error: [new Error('The agents could not be read')] },
  },
  key: (state) =>
    JSON.stringify({
      value: state.value,
      streamUp: state.context.streamUp,
      missedEvents: state.context.missedEvents,
      loadAgain: state.context.loadAgain,
      replay: Array.isArray(state.context.replay) ? 'list' : state.context.replay,
    }),
  rest: (state) =>
    hasState(state, 'workspace.idle') || hasState(state, 'workspace.failed') || hasState(state, 'ready.settled'),
  recordActions: true,
});

const buffered = walkMachine({
  machine,
  events: [
    { type: 'LOAD' },
    { type: 'SYNC_RUNS' },
    { type: 'SERVER_EVENT', event: serverEvents[0] },
    { type: 'SERVER_EVENT', event: serverEvents[1] },
  ],
  replies: {
    fetchSnapshot: { done: [snapshot], error: [new Error('The server is down')] },
    fetchRuns: { done: [[], [{ id: 'r' }]], error: [new Error('The runs could not be read')] },
    fetchAgents: { done: [[], [{ id: 'agent' }]], error: [new Error('The agents could not be read')] },
  },
  key: (state) =>
    JSON.stringify({
      value: state.value,
      streamUp: state.context.streamUp,
      missedEvents: state.context.missedEvents,
      loadAgain: state.context.loadAgain,
      replay: Array.isArray(state.context.replay)
        ? `${state.context.replay
            .slice(0, 2)
            .map((event: { type: string }) => event.type)
            .join(',')}${state.context.replay.length > 2 ? ',more' : ''}`
        : state.context.replay,
    }),
  rest: (state) =>
    hasState(state, 'workspace.idle') || hasState(state, 'workspace.failed') || hasState(state, 'ready.settled'),
  maxStates: 5000,
});

const context = (state: WalkSnapshot) => state.context as Record<string, any>;
const streamRegion = (state: WalkSnapshot) => serialize((state.value as Record<string, unknown>).stream);
const workspaceRegion = (state: WalkSnapshot) => serialize((state.value as Record<string, unknown>).workspace);
const streamUp = (state: WalkSnapshot) => hasState(state, 'stream.on.up');
const atRest = (state: WalkSnapshot) =>
  hasState(state, 'workspace.idle') || hasState(state, 'workspace.failed') || hasState(state, 'ready.settled');
const inFlight = (state: WalkSnapshot) =>
  hasState(state, 'workspace.opening') || hasState(state, 'syncing') || hasState(state, 'refreshing');
const streaming = ['CONNECT', 'DISCONNECT', 'STREAM_UP', 'STREAM_DOWN'];

interface MachineNode {
  id: string;
  ownEvents?: string[];
  states?: Record<string, MachineNode>;
}

function handlersOf(event: string): string[] {
  const found: string[] = [];
  const visit = (node: MachineNode) => {
    if ((node.ownEvents ?? []).includes(event)) found.push(node.id);
    for (const child of Object.values(node.states ?? {})) visit(child);
  };
  visit(machine as unknown as MachineNode);
  return found;
}

describe('the session between the interface and the server', () => {
  it('reaches every phase of the stream and the workspace', () => {
    expect(walk.snapshots.size).toBe(118);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, ['CONNECT', 'DISCONNECT', 'LOAD', 'SYNC_RUNS', 'STREAM_UP', 'STREAM_DOWN', 'SERVER_EVENT'])
    ).toEqual([]);
    expect(
      eventTypesWithoutEdges(buffered, ['LOAD', 'SYNC_RUNS', 'SERVER_EVENT'])
    ).toEqual([]);
  });

  it('the stream flag is true exactly while the stream is up', () => {
    expect(breaches(walk, (state) => context(state).streamUp === streamUp(state))).toEqual([]);
  });

  it('leaving the stream records that events may have been missed', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => !(streamUp(from) && !streamUp(to)) || context(to).missedEvents === true)
    ).toEqual([]);
  });

  it('the replay buffer is held only while a request is in flight', () => {
    expect(
      breaches(
        walk,
        (state) =>
          (!atRest(state) || context(state).replay === null) && (!inFlight(state) || Array.isArray(context(state).replay))
      )
    ).toEqual([]);
  });

  it('a request begins by emptying the replay buffer', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(
            (!hasState(from, 'workspace.opening') && hasState(to, 'workspace.opening')) ||
            (!hasState(from, 'refreshing') && hasState(to, 'refreshing')) ||
            (!hasState(from, 'syncing') && hasState(to, 'syncing'))
          ) || serialize(context(to).replay) === '[]'
      )
    ).toEqual([]);
  });

  it('a load asked for while another is running is not forgotten', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(
            edge.event.type === 'LOAD' &&
            (hasState(from, 'workspace.opening') || hasState(from, 'refreshing'))
          ) || context(to).loadAgain === true
      )
    ).toEqual([]);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        const entersOpening = hasState(to, 'workspace.opening') && !hasState(from, 'workspace.opening');
        const entersRefreshing = hasState(to, 'ready.refreshing') && !hasState(from, 'ready.refreshing');
        return !(entersOpening || entersRefreshing) || context(to).loadAgain === false;
      })
    ).toEqual([]);
  });

  it('a settled workspace holds no pending load', () => {
    expect(
      breaches(walk, (state) => !hasState(state, 'ready.settled') || context(state).loadAgain === false)
    ).toEqual([]);
  });

  it('a failed load forgets the load asked for while it ran', () => {
    expect(
      breaches(walk, (state) => !hasState(state, 'workspace.failed') || context(state).loadAgain === false)
    ).toEqual([]);
  });

  it('a reconnect while settled catches up once and clears the missed mark', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(
            edge.event.type === 'STREAM_UP' &&
            streamUp(from) &&
            hasState(from, 'ready.settled') &&
            context(from).missedEvents === true
          ) || (hasState(to, 'ready.refreshing') && context(to).missedEvents === false)
      )
    ).toEqual([]);
    expect(
      breaches(
        walk,
        (state) => !(hasState(state, 'ready.settled') && streamUp(state)) || context(state).missedEvents === false
      )
    ).toEqual([]);
  });

  it('the missed mark is cleared only by a request started while the stream is up', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(context(from).missedEvents === true && context(to).missedEvents === false) ||
          (streamUp(to) && (hasState(to, 'workspace.opening') || hasState(to, 'ready.refreshing')))
      )
    ).toEqual([]);
  });

  it('connect and disconnect never move the workspace', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !['CONNECT', 'DISCONNECT'].includes(edge.event.type) || workspaceRegion(from) === workspaceRegion(to)
      )
    ).toEqual([]);
  });

  it('nothing the workspace does moves the stream', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) => streaming.includes(edge.event.type) || streamRegion(from) === streamRegion(to)
      )
    ).toEqual([]);
  });

  it('the stream coming up moves the load only to retry a failure or catch up on missed events', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!['STREAM_UP', 'STREAM_DOWN'].includes(edge.event.type)) return true;
        if (workspaceRegion(from) === workspaceRegion(to)) return true;
        if (hasState(from, 'workspace.failed')) return hasState(to, 'workspace.opening');
        if (hasState(from, 'ready.settled') && context(from).missedEvents) return hasState(to, 'ready.refreshing');
        return false;
      })
    ).toEqual([]);
  });

  it('a server event is handled in exactly one place, and the machine itself handles nothing', () => {
    expect(handlersOf('SERVER_EVENT')).toEqual(['session.workspace']);
    expect((machine as unknown as MachineNode).ownEvents ?? []).toEqual([]);
  });

  it('a server event is applied exactly once and never buffered at rest', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'SERVER_EVENT') return true;
        if (edge.actions.filter((action) => action === 'applyEvent').length !== 1) return false;
        return !hasState(from, 'ready.settled') || context(to).replay === null;
      })
    ).toEqual([]);
  });

  it('the first server events a request collects are kept, in order, for its answer', () => {
    expect(buffered.snapshots.size).toBe(157);
    expect(
      edgeBreaches(buffered, (edge, from, to) => {
        if (edge.event.type !== 'SERVER_EVENT') return true;
        const before = context(from).replay;
        const after = context(to).replay;
        if (!Array.isArray(before)) return after === before;
        if (!Array.isArray(after)) return false;
        if (before.length >= 2) return after.length === before.length + 1;
        const sent = (edge.event as Record<string, any>).event as Record<string, unknown>;
        return (
          after.length === before.length + 1 &&
          before.every((event: Record<string, unknown>, index: number) => event.type === after[index].type) &&
          (after[before.length] as Record<string, unknown>).type === sent.type
        );
      })
    ).toEqual([]);
  });

  it('the runs and agents are asked for only after a snapshot has answered', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(hasState(to, 'ready') && !hasState(from, 'ready')) ||
          ((hasState(from, 'workspace.opening') || hasState(from, 'refreshing')) &&
            edge.event.type.startsWith('xstate.done.actor.0.session.workspace'))
      )
    ).toEqual([]);
  });

  it('every phase of the session can still come to rest', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });
});
