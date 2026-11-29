import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, fromCallback, fromPromise } from 'xstate';
import type { AgentInfo, Run, ServerEvent, SpecFileData, WorkspaceSnapshot } from '../../core';
import { emptyUsage, hashText } from '../../core';
import { sessionMachine } from '../../store/sessionMachine';
import type { SessionEvent } from '../../store/sessionMachine';

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  checkpoint: vi.fn(),
  runs: vi.fn(),
  agents: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('../../api/client', async (original) => {
  const real = await original<typeof import('../../api/client')>();
  return {
    ...real,
    api: { ...real.api, workspace: mocks.workspace, checkpoint: mocks.checkpoint, runs: mocks.runs, agents: mocks.agents },
    subscribeToServer: mocks.subscribe,
  };
});

import { ApiError } from '../../api/client';
import { checkpoint, connect, loadRunsAndAgents, loadWorkspace, resetSession } from '../../store/actions';
import { getState, resetState, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SNAPSHOT: WorkspaceSnapshot = {
  name: 'sakuban',
  root: '/ws',
  specDir: 'spec',
  git: null,
  files: [file('01-engine.md', '# Engine\n\nIntro.\n\n## Runs\n\nA run uses a worktree.')],
  runs: { available: true, reason: null }, runMode: 'execute',
};

const AGENT: AgentInfo = {
  id: 'claude',
  label: 'Claude Code',
  available: true,
  version: '2.1.322',
  reason: null,
  models: [{ id: 'fable', label: 'Fable' }],
  efforts: [],
  defaultModel: null, isolation: 'off', isolationModes: ['off'], billingNote: null,
};

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'r1',
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: ['01-engine#runs'],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: null,
    model: null,
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'rev',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'running',
    endReason: null,
    createdAt: '2026-11-15T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
    ...overrides,
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function harness() {
  const snapshots: Deferred<WorkspaceSnapshot>[] = [];
  const runs: Deferred<Run[]>[] = [];
  const agents: Deferred<AgentInfo[]>[] = [];
  const stops: Array<ReturnType<typeof vi.fn>> = [];
  let push: ((event: SessionEvent) => void) | null = null;

  const actions = {
    applyEvent: vi.fn(),
    applySnapshot: vi.fn(),
    applyRuns: vi.fn(),
    applyAgents: vi.fn(),
    showOpening: vi.fn(),
    showFailed: vi.fn(),
    showConnected: vi.fn(),
  };

  const logic = sessionMachine.provide({
    actors: {
      stream: fromCallback<SessionEvent>(({ sendBack }) => {
        push = sendBack;
        const stop = vi.fn();
        stops.push(stop);
        return stop;
      }),
      fetchSnapshot: fromPromise<WorkspaceSnapshot>(() => {
        const request = deferred<WorkspaceSnapshot>();
        snapshots.push(request);
        return request.promise;
      }),
      fetchRuns: fromPromise<Run[]>(() => {
        const request = deferred<Run[]>();
        runs.push(request);
        return request.promise;
      }),
      fetchAgents: fromPromise<AgentInfo[]>(() => {
        const request = deferred<AgentInfo[]>();
        agents.push(request);
        return request.promise;
      }),
    },
    actions,
  });

  const actor = createActor(logic).start();
  const deliver = (event: SessionEvent): void => {
    if (!push) throw new Error('The stream is not connected');
    push(event);
  };
  return { actor, actions, snapshots, runs, agents, stops, deliver };
}

type Harness = ReturnType<typeof harness>;

const stateOf = (h: Harness) => h.actor.getSnapshot().value;

const last = <T>(items: T[]): T => items[items.length - 1];

async function answerLoad(h: Harness, snapshot: WorkspaceSnapshot = SNAPSHOT): Promise<void> {
  last(h.snapshots).resolve(snapshot);
  await tick();
  last(h.runs).resolve([makeRun()]);
  last(h.agents).resolve([AGENT]);
  await tick();
}

async function openWorkspace(h: Harness): Promise<void> {
  h.actor.send({ type: 'LOAD' });
  await answerLoad(h);
}

describe('session machine', () => {
  it('opens the workspace: one snapshot, then runs and agents, then settles', async () => {
    const h = harness();
    h.actor.send({ type: 'LOAD' });

    expect(h.actions.showOpening).toHaveBeenCalledTimes(1);
    expect(h.snapshots).toHaveLength(1);
    expect(h.runs).toHaveLength(0);
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: 'opening' });

    h.snapshots[0].resolve(SNAPSHOT);
    await tick();

    expect(h.actions.applySnapshot).toHaveBeenCalledTimes(1);
    expect(h.actions.applySnapshot.mock.calls[0][1]).toEqual({ snapshot: SNAPSHOT, replay: [], first: true });
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: { syncing: { runs: 'pending', agents: 'pending' } } } });
    expect(h.runs).toHaveLength(1);
    expect(h.agents).toHaveLength(1);

    h.runs[0].resolve([makeRun({ id: 'r1' })]);
    await tick();
    expect(h.actions.applyRuns).toHaveBeenCalledTimes(1);
    expect(h.actions.applyRuns.mock.calls[0][1]).toEqual({ runs: [makeRun({ id: 'r1' })], replay: [] });
    expect(h.actions.applyAgents).not.toHaveBeenCalled();
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: { syncing: { runs: 'done', agents: 'pending' } } } });

    h.agents[0].resolve([AGENT]);
    await tick();
    expect(h.actions.applyAgents).toHaveBeenCalledWith(expect.anything(), { agents: [AGENT] });
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: 'settled' } });
  });

  it('shows a failed first load, and reads again on LOAD or when the stream comes up', async () => {
    const h = harness();
    const failure = new Error('The Sakuban server is not reachable');
    h.actor.send({ type: 'LOAD' });
    h.snapshots[0].reject(failure);
    await tick();

    expect(stateOf(h)).toEqual({ stream: 'off', workspace: 'failed' });
    expect(h.actions.showFailed).toHaveBeenCalledWith(expect.anything(), { error: failure });
    expect(h.actor.getSnapshot().context.replay).toBeNull();
    h.actor.send({ type: 'SERVER_EVENT', event: { type: 'hello' } });
    expect(h.actor.getSnapshot().context.replay).toBeNull();

    h.actor.send({ type: 'LOAD' });
    expect(h.actions.showOpening).toHaveBeenCalledTimes(2);
    expect(h.snapshots).toHaveLength(2);

    h.snapshots[1].reject(failure);
    await tick();
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: 'failed' });

    h.actor.send({ type: 'CONNECT' });
    h.deliver({ type: 'STREAM_UP' });
    expect(h.actions.showOpening).toHaveBeenCalledTimes(3);
    expect(h.snapshots).toHaveLength(3);
    expect(stateOf(h)).toEqual({ stream: { on: 'up' }, workspace: 'opening' });
  });

  it('records the events of a request and hands them back on top of its answer', async () => {
    const h = harness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'LOAD' });

    const duringSnapshot = { type: 'git', git: null } as ServerEvent;
    const alsoDuringSnapshot = { type: 'run', run: makeRun({ id: 'r1' }) } as ServerEvent;
    h.deliver({ type: 'SERVER_EVENT', event: duringSnapshot });
    h.deliver({ type: 'SERVER_EVENT', event: alsoDuringSnapshot });
    expect(h.actions.applyEvent).toHaveBeenCalledTimes(2);
    expect(h.actions.applyEvent.mock.calls[1][1]).toEqual({ event: alsoDuringSnapshot });

    h.snapshots[0].resolve(SNAPSHOT);
    await tick();
    expect(h.actions.applySnapshot.mock.calls[0][1]).toEqual({
      snapshot: SNAPSHOT,
      replay: [duringSnapshot, alsoDuringSnapshot],
      first: true,
    });

    const duringRuns = { type: 'run', run: makeRun({ id: 'r2' }) } as ServerEvent;
    h.deliver({ type: 'SERVER_EVENT', event: duringRuns });
    h.runs[0].resolve([makeRun({ id: 'r1' })]);
    await tick();
    expect(h.actions.applyRuns.mock.calls[0][1]).toEqual({
      runs: [makeRun({ id: 'r1' })],
      replay: [duringRuns],
    });

    h.agents[0].resolve([AGENT]);
    await tick();
    expect(h.actions.applyRuns).toHaveBeenCalledTimes(1);
    expect(h.actor.getSnapshot().context.replay).toBeNull();
    h.deliver({ type: 'SERVER_EVENT', event: { type: 'hello' } });
    expect(h.actions.applyEvent).toHaveBeenCalledTimes(4);
    expect(h.actor.getSnapshot().context.replay).toBeNull();
  });

  it('reads once more after a load asked for during a load, and no more', async () => {
    const h = harness();
    h.actor.send({ type: 'LOAD' });
    h.actor.send({ type: 'LOAD' });
    h.actor.send({ type: 'LOAD' });

    expect(h.snapshots).toHaveLength(1);
    expect(h.actions.showOpening).toHaveBeenCalledTimes(1);

    await answerLoad(h);
    expect(h.snapshots).toHaveLength(2);

    await answerLoad(h);
    expect(h.snapshots).toHaveLength(2);
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: 'settled' } });
  });

  it('reports the stream up once, and only a drop makes the state news', () => {
    const h = harness();
    h.actor.send({ type: 'CONNECT' });
    h.deliver({ type: 'STREAM_UP' });
    expect(h.actions.showConnected).toHaveBeenCalledTimes(1);
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: true });
    expect(h.snapshots).toHaveLength(0);

    h.deliver({ type: 'STREAM_DOWN' });
    h.deliver({ type: 'STREAM_DOWN' });
    expect(h.actions.showConnected).toHaveBeenCalledTimes(2);
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: false });
  });

  it('reads the workspace again when the stream comes back after a drop', async () => {
    const h = harness();
    await openWorkspace(h);
    expect(h.snapshots).toHaveLength(1);

    h.actor.send({ type: 'CONNECT' });
    h.deliver({ type: 'STREAM_UP' });
    expect(h.snapshots).toHaveLength(1);

    h.deliver({ type: 'STREAM_DOWN' });
    expect(stateOf(h)).toEqual({ stream: { on: 'down' }, workspace: { ready: 'settled' } });
    h.deliver({ type: 'STREAM_UP' });
    await tick();

    expect(h.snapshots).toHaveLength(2);
    h.snapshots[1].resolve(SNAPSHOT);
    await tick();
    expect(h.actions.applySnapshot.mock.calls[1][1]).toEqual({ snapshot: SNAPSHOT, replay: [], first: false });
  });

  it('reads the workspace again when the stream was closed and opened again, but not when it had never come up', async () => {
    const h = harness();
    await openWorkspace(h);

    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'DISCONNECT' });
    h.actor.send({ type: 'CONNECT' });
    h.deliver({ type: 'STREAM_UP' });
    await tick();
    expect(h.snapshots).toHaveLength(1);

    h.actor.send({ type: 'DISCONNECT' });
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: false });
    h.actor.send({ type: 'CONNECT' });
    expect(h.snapshots).toHaveLength(1);
    h.deliver({ type: 'STREAM_UP' });
    await tick();
    expect(h.snapshots).toHaveLength(2);
  });

  it('reads once more when the stream drops and returns during a read', async () => {
    const h = harness();
    await openWorkspace(h);
    h.actor.send({ type: 'CONNECT' });
    h.deliver({ type: 'STREAM_UP' });

    h.actor.send({ type: 'LOAD' });
    expect(h.snapshots).toHaveLength(2);
    h.deliver({ type: 'STREAM_DOWN' });
    h.deliver({ type: 'STREAM_UP' });

    await answerLoad(h);
    expect(h.snapshots).toHaveLength(3);

    await answerLoad(h);
    expect(h.snapshots).toHaveLength(3);
    expect(stateOf(h)).toEqual({ stream: { on: 'up' }, workspace: { ready: 'settled' } });
  });

  it('starts both reads again when the runs are asked for during a read', async () => {
    const h = harness();
    h.actor.send({ type: 'LOAD' });
    h.snapshots[0].resolve(SNAPSHOT);
    await tick();
    expect(h.runs).toHaveLength(1);
    expect(h.agents).toHaveLength(1);

    h.actor.send({ type: 'SYNC_RUNS' });
    expect(h.runs).toHaveLength(2);
    expect(h.agents).toHaveLength(2);
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: { syncing: { runs: 'pending', agents: 'pending' } } } });

    h.runs[0].resolve([makeRun({ id: 'old' })]);
    h.agents[0].resolve([]);
    await tick();
    expect(h.actions.applyRuns).not.toHaveBeenCalled();
    expect(h.actions.applyAgents).not.toHaveBeenCalled();

    h.runs[1].resolve([makeRun({ id: 'new' })]);
    h.agents[1].resolve([AGENT]);
    await tick();
    expect(h.actions.applyRuns).toHaveBeenCalledTimes(1);
    expect(h.actions.applyRuns.mock.calls[0][1]).toEqual({ runs: [makeRun({ id: 'new' })], replay: [] });
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: 'settled' } });
  });

  it('reads only the runs and the agents on SYNC_RUNS, and keeps the list when runs fail', async () => {
    const h = harness();
    await openWorkspace(h);

    h.actor.send({ type: 'SYNC_RUNS' });
    expect(h.snapshots).toHaveLength(1);
    expect(h.runs).toHaveLength(2);
    expect(h.agents).toHaveLength(2);

    h.runs[1].reject(new ApiError(500, 'The runs could not be read', null));
    await tick();
    expect(h.actions.applyRuns).toHaveBeenCalledTimes(1);

    h.agents[1].resolve([AGENT]);
    await tick();
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: 'settled' } });
  });

  it('keeps the page as it is when a later snapshot fails', async () => {
    const h = harness();
    await openWorkspace(h);
    const openings = h.actions.showOpening.mock.calls.length;

    h.actor.send({ type: 'LOAD' });
    h.snapshots[1].reject(new Error('The Sakuban server is not reachable'));
    await tick();

    expect(stateOf(h)).toEqual({ stream: 'off', workspace: { ready: 'settled' } });
    expect(h.actions.showFailed).not.toHaveBeenCalled();
    expect(h.actions.showOpening).toHaveBeenCalledTimes(openings);
  });

  it('applies every server event exactly once, whatever the state', async () => {
    const reached = {
      idle: { workspace: 'idle' },
      opening: { workspace: 'opening' },
      failed: { workspace: 'failed' },
      syncing: { workspace: { ready: { syncing: { runs: 'pending', agents: 'pending' } } } },
      settled: { workspace: { ready: 'settled' } },
      refreshing: { workspace: { ready: 'refreshing' } },
    } as const;
    const reachStream = (h: Harness, where: 'off' | 'connecting' | 'up' | 'down'): void => {
      if (where === 'off') return;
      h.actor.send({ type: 'CONNECT' });
      if (where === 'connecting') return;
      h.deliver({ type: 'STREAM_UP' });
      if (where === 'up') return;
      h.deliver({ type: 'STREAM_DOWN' });
    };
    const reachWorkspace = async (h: Harness, where: 'idle' | 'opening' | 'failed' | 'syncing' | 'settled' | 'refreshing'): Promise<void> => {
      if (where === 'idle') return;
      h.actor.send({ type: 'LOAD' });
      if (where === 'opening') return;
      if (where === 'failed') {
        h.snapshots[0].reject(new Error('The Sakuban server is not reachable'));
        await tick();
        return;
      }
      h.snapshots[0].resolve(SNAPSHOT);
      await tick();
      if (where === 'syncing') return;
      h.runs[0].resolve([makeRun()]);
      h.agents[0].resolve([AGENT]);
      await tick();
      if (where === 'refreshing') h.actor.send({ type: 'LOAD' });
    };

    const workspaceStates = ['idle', 'opening', 'failed', 'syncing', 'settled', 'refreshing'] as const;
    const streamStates = ['off', 'connecting', 'up', 'down'] as const;
    for (const stream of streamStates) {
      for (const where of workspaceStates) {
        const h = harness();
        reachStream(h, stream);
        await reachWorkspace(h, where);
        expect(h.actor.getSnapshot().matches(reached[where]), `${stream} / ${where}`).toBe(true);
        h.actions.applyEvent.mockClear();

        const event = { type: 'run', run: makeRun({ id: `${stream}-${where}` }) } as ServerEvent;
        h.actor.send({ type: 'SERVER_EVENT', event });

        const at = `${stream} / ${where}`;
        expect(h.actions.applyEvent.mock.calls, at).toHaveLength(1);
        expect(h.actions.applyEvent.mock.calls[0][1], at).toEqual({ event });
      }
    }
  });

  it('stops the stream on DISCONNECT and starts a new one on CONNECT', () => {
    const h = harness();
    h.actor.send({ type: 'CONNECT' });
    expect(h.stops).toHaveLength(1);
    h.deliver({ type: 'STREAM_UP' });
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: true });

    h.actor.send({ type: 'DISCONNECT' });
    expect(h.stops[0]).toHaveBeenCalledTimes(1);
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: false });
    expect(stateOf(h)).toEqual({ stream: 'off', workspace: 'idle' });

    h.actor.send({ type: 'CONNECT' });
    expect(h.stops).toHaveLength(2);
    h.deliver({ type: 'STREAM_UP' });
    expect(h.actions.showConnected).toHaveBeenLastCalledWith(expect.anything(), { connected: true });
  });
});

describe('the session the store keeps', () => {
  let streamEvent: ((event: ServerEvent) => void) | null = null;
  let streamStatus: ((connected: boolean) => void) | null = null;
  const unsubscribe = vi.fn();

  beforeEach(() => {
    resetSession();
    vi.resetAllMocks();
    resetState();
    streamEvent = null;
    streamStatus = null;
    mocks.subscribe.mockImplementation((onEvent: (event: ServerEvent) => void, onStatus: (connected: boolean) => void) => {
      streamEvent = onEvent;
      streamStatus = onStatus;
      return unsubscribe;
    });
  });

  it('opens the workspace and follows the stream, as the app does', async () => {
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValueOnce([makeRun({ id: 'r1' })]);
    mocks.agents.mockResolvedValueOnce([AGENT]);

    const opening = loadWorkspace();
    const close = connect();
    await opening;

    expect(getState().phase).toBe('ready');
    expect(getState().info).toEqual({ name: 'sakuban', root: '/ws', specDir: 'spec' });
    expect(getState().files.map((f) => f.path)).toEqual(['01-engine.md']);
    expect(getState().spec.chapters.map((c) => c.key)).toEqual(['01-engine']);
    expect(getState().runs.map((r) => r.id)).toEqual(['r1']);
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [AGENT] });
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);

    streamStatus!(true);
    expect(getState().connected).toBe(true);

    close();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('opens the document for an old ledger address, and puts the address back to the document’s', async () => {
    window.history.replaceState(null, '', '#/ledger');
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValue([]);

    await loadWorkspace();

    expect(getState()).toMatchObject({ phase: 'ready', view: 'document', selectedRef: null });
    expect(window.location.hash).toBe('#/');
  });

  it('keeps a run event that arrived while the runs list was on its way', async () => {
    const answer = deferred<Run[]>();
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockReturnValueOnce(answer.promise);
    mocks.agents.mockResolvedValueOnce([]);

    const opening = loadWorkspace();
    connect();
    await tick();

    const finished = makeRun({ id: 'R', status: 'succeeded', endReason: 'completed' });
    streamEvent!({ type: 'run', run: finished });
    expect(getState().runs.find((r) => r.id === 'R')?.status).toBe('succeeded');

    answer.resolve([makeRun({ id: 'R', status: 'running' })]);
    await opening;
    expect(getState().runs.find((r) => r.id === 'R')?.status).toBe('succeeded');
  });

  it('does not lay an event from before the runs were asked for over their answer', async () => {
    const answer = deferred<WorkspaceSnapshot>();
    mocks.workspace.mockReturnValueOnce(answer.promise);
    mocks.runs.mockResolvedValueOnce([makeRun({ id: 'R', status: 'succeeded', endReason: 'completed' })]);
    mocks.agents.mockResolvedValueOnce([]);

    const opening = loadWorkspace();
    connect();
    await tick();
    streamStatus!(true);
    streamEvent!({ type: 'run', run: makeRun({ id: 'R', status: 'running' }) });
    streamStatus!(false);

    answer.resolve(SNAPSHOT);
    await opening;
    expect(getState().runs.find((r) => r.id === 'R')?.status).toBe('succeeded');
  });

  it('keeps the agents it found on screen through a later lookup, even one that fails', async () => {
    mocks.workspace.mockResolvedValue(SNAPSHOT);
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValueOnce([AGENT]);
    await loadWorkspace();
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [AGENT] });

    const later = deferred<AgentInfo[]>();
    mocks.agents.mockReturnValueOnce(later.promise);
    const again = loadRunsAndAgents();
    await tick();
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [AGENT] });
    const renamed = { ...AGENT, label: 'Claude Code, updated' };
    later.resolve([renamed]);
    await again;
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [renamed] });

    mocks.agents.mockRejectedValueOnce(new Error('The server did not answer'));
    await loadRunsAndAgents();
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [renamed] });
  });

  it('says it is looking again when the author retries a lookup that failed', async () => {
    mocks.workspace.mockResolvedValue(SNAPSHOT);
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockRejectedValueOnce(new Error('The server did not answer'));
    await loadWorkspace();
    expect(getState().agentDiscovery).toEqual({ status: 'failed', reason: 'The server did not answer' });

    const retry = deferred<AgentInfo[]>();
    mocks.agents.mockReturnValueOnce(retry.promise);
    const again = loadRunsAndAgents();
    await tick();
    expect(getState().agentDiscovery).toEqual({ status: 'loading' });
    retry.resolve([AGENT]);
    await again;
    expect(getState().agentDiscovery).toEqual({ status: 'ready', agents: [AGENT] });
  });

  it('opens an empty workspace with both side panels closed, and leaves them as the author sets them after', async () => {
    setState({ contentsOpen: true, marginOpen: true });
    mocks.workspace.mockResolvedValue({ ...SNAPSHOT, files: [] });
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValue([]);

    await loadWorkspace();
    expect(getState()).toMatchObject({ phase: 'ready', contentsOpen: false, marginOpen: false });

    setState({ contentsOpen: true });
    await loadWorkspace();
    expect(getState()).toMatchObject({ contentsOpen: true, marginOpen: false });
  });

  it('leaves the side panels alone when the workspace has chapters', async () => {
    setState({ contentsOpen: true, marginOpen: true });
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValue([]);

    await loadWorkspace();
    expect(getState()).toMatchObject({ contentsOpen: true, marginOpen: true });
  });

  it('keeps a selection and an editor on what arrived while the snapshot was on its way', async () => {
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValue([]);
    await loadWorkspace();
    connect();

    const answer = deferred<WorkspaceSnapshot>();
    mocks.workspace.mockReturnValueOnce(answer.promise);
    const refreshing = loadWorkspace();
    await tick();

    const added = file('02-new.md', '# New\n\nJust written.\n\n## Part\n\nMore.');
    streamEvent!({ type: 'files', changed: [added], removed: [], git: null });
    setState({ selectedRef: '02-new#part', editingRef: '02-new#part', rawChapterKey: '02-new' });

    answer.resolve(SNAPSHOT);
    await refreshing;
    expect(getState().spec.chapterByKey.has('02-new')).toBe(true);
    expect(getState()).toMatchObject({ selectedRef: '02-new#part', editingRef: '02-new#part', rawChapterKey: '02-new' });
  });

  it('drops a chapter that is in neither the snapshot nor the events, and what was selected in it', async () => {
    const stale = file('09-gone.md', '# Gone\n\nDeleted while the page was not listening.');
    mocks.workspace.mockResolvedValueOnce({ ...SNAPSHOT, files: [...SNAPSHOT.files, stale] });
    mocks.runs.mockResolvedValue([]);
    mocks.agents.mockResolvedValue([]);
    await loadWorkspace();
    setState({ selectedRef: '09-gone#gone', rawChapterKey: '09-gone' });

    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    await loadWorkspace();
    expect(getState().spec.chapterByKey.has('09-gone')).toBe(false);
    expect(getState()).toMatchObject({ selectedRef: null, rawChapterKey: null });
  });

  it('keeps a run open that was started while the runs list was on its way', async () => {
    const answer = deferred<Run[]>();
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockReturnValueOnce(answer.promise);
    mocks.agents.mockResolvedValueOnce([]);

    const opening = loadWorkspace();
    connect();
    await tick();

    const started = makeRun({ id: 'NEW', status: 'queued' });
    setState((s) => ({ runs: [started, ...s.runs], openRunId: 'NEW', compareIds: ['NEW', 'GONE'] }));
    streamEvent!({ type: 'run', run: started });

    answer.resolve([makeRun({ id: 'OLD', status: 'succeeded' })]);
    await opening;
    expect(getState().runs.map((r) => r.id).sort()).toEqual(['NEW', 'OLD']);
    expect(getState().openRunId).toBe('NEW');
    expect(getState().compareIds).toEqual(['NEW']);
  });

  it('closes a run that is no longer in the list', async () => {
    mocks.workspace.mockResolvedValue(SNAPSHOT);
    mocks.runs.mockResolvedValueOnce([makeRun({ id: 'r1' })]);
    mocks.agents.mockResolvedValue([]);
    await loadWorkspace();
    setState({ openRunId: 'r1' });

    mocks.runs.mockResolvedValueOnce([]);
    await loadWorkspace();
    expect(getState().runs).toEqual([]);
    expect(getState().openRunId).toBeNull();
  });

  it('keeps a newer readiness event when a checkpoint response arrives late', async () => {
    const answer = deferred<{ git: null; runs: WorkspaceSnapshot['runs'] }>();
    mocks.checkpoint.mockReturnValueOnce(answer.promise);
    connect();
    const saving = checkpoint('First checkpoint');
    const runs = { available: false, reason: 'A merge is in progress.' };
    streamEvent!({ type: 'git', git: null, runs });
    answer.resolve({ git: null, runs: SNAPSHOT.runs });
    expect(await saving).toBe(true);
    expect(getState().runsAvailable).toEqual(runs);
  });

  it('keeps live run readiness when a workspace snapshot arrives late', async () => {
    const answer = deferred<WorkspaceSnapshot>();
    mocks.workspace.mockReturnValueOnce(answer.promise);
    mocks.runs.mockResolvedValueOnce([]);
    mocks.agents.mockResolvedValueOnce([]);
    const opening = loadWorkspace();
    connect();
    const runs = { available: false, reason: 'Make a first commit.' };
    streamEvent!({ type: 'git', git: null, runs });
    answer.resolve(SNAPSHOT);
    await opening;
    expect(getState().runsAvailable).toEqual(runs);
    streamEvent!({ type: 'files', changed: [], removed: [], git: null, runs: SNAPSHOT.runs });
    expect(getState().runsAvailable).toEqual(SNAPSHOT.runs);
  });

  it('keeps a files event that arrived while the snapshot was on its way', async () => {
    const answer = deferred<WorkspaceSnapshot>();
    mocks.workspace.mockReturnValueOnce(answer.promise);
    mocks.runs.mockResolvedValueOnce([]);
    mocks.agents.mockResolvedValueOnce([]);

    const opening = loadWorkspace();
    connect();
    await tick();

    const newer = '# Engine\n\nNewer text.\n';
    streamEvent!({ type: 'files', changed: [file('01-engine.md', newer)], removed: [], git: null });
    answer.resolve(SNAPSHOT);
    await opening;

    expect(getState().files).toHaveLength(1);
    expect(getState().files[0].content).toBe(newer);
  });

  it('shows why the workspace could not be opened, and shows it opening on a retry', async () => {
    mocks.workspace.mockRejectedValueOnce(new ApiError(0, 'The Sakuban server is not reachable', null));
    await loadWorkspace();
    expect(getState().phase).toBe('error');
    expect(getState().error).toBe('The Sakuban server is not reachable');

    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValueOnce([]);
    mocks.agents.mockResolvedValueOnce([]);
    const retry = loadWorkspace();
    expect(getState().phase).toBe('loading');
    expect(getState().error).toBeNull();
    await retry;
    expect(getState().phase).toBe('ready');
  });

  it('leaves the runs on screen when a refresh cannot read them', async () => {
    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockResolvedValueOnce([makeRun({ id: 'R' })]);
    mocks.agents.mockResolvedValueOnce([]);
    await loadWorkspace();
    const runs = getState().runs;
    expect(runs.map((r) => r.id)).toEqual(['R']);

    mocks.workspace.mockResolvedValueOnce(SNAPSHOT);
    mocks.runs.mockRejectedValueOnce(new ApiError(500, 'The runs could not be read', null));
    mocks.agents.mockResolvedValueOnce([]);
    await loadWorkspace();

    expect(getState().runs).toBe(runs);
    expect(getState().phase).toBe('ready');
  });
});
