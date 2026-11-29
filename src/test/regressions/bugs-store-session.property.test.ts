import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Run, RunStatus, ServerEvent, SpecFileData, WorkspaceSnapshot } from '../../core';
import { emptyUsage, parseChapter } from '../../core';

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), runs: vi.fn(), agents: vi.fn(), subscribe: vi.fn() }));

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    api: { ...original.api, workspace: mocks.workspace, runs: mocks.runs, agents: mocks.agents, writeFile: vi.fn() },
    subscribeToServer: mocks.subscribe,
  };
});

import { connect, loadRunsAndAgents, loadWorkspace, resetSession } from '../../store/actions';
import { getState, resetState, setState } from '../../store/store';
import { chapterSources, file, flush } from './bugs-store-arbitraries';

const ONE = '# One <!-- section:id="one" -->\n\nFirst.';
let pushEvent: ((event: ServerEvent) => void) | null = null;
let pushStatus: ((up: boolean) => void) | null = null;

function snapshot(files: SpecFileData[]): WorkspaceSnapshot {
  return { name: 'ws', root: '/ws', specDir: 'spec', git: null, files, runs: { available: true, reason: null }, runMode: 'execute' };
}

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'R',
    sectionRef: '01-one#one',
    sectionTitle: 'One',
    scope: 'slice',
    coveredRefs: ['01-one#one'],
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

async function openOnce(): Promise<void> {
  resetSession();
  resetState();
  mocks.workspace.mockResolvedValueOnce(snapshot([file('01-one.md', ONE)]));
  mocks.runs.mockResolvedValueOnce([]);
  mocks.agents.mockResolvedValueOnce([]);
  await loadWorkspace();
  connect();
  await flush();
  pushStatus!(true);
  await flush();
}

beforeEach(() => {
  mocks.workspace.mockReset();
  mocks.runs.mockReset();
  mocks.agents.mockReset();
  mocks.subscribe.mockReset();
  pushEvent = null;
  pushStatus = null;
  mocks.subscribe.mockImplementation((onEvent: (event: ServerEvent) => void, onStatus: (up: boolean) => void) => {
    pushEvent = onEvent;
    pushStatus = onStatus;
    return () => {};
  });
  mocks.workspace.mockResolvedValue(snapshot([file('01-one.md', ONE)]));
  mocks.runs.mockResolvedValue([]);
  mocks.agents.mockResolvedValue([]);
  window.history.replaceState(null, '', '#/');
});

describe('close three gaps found in review of the session and the edit queue (59ffe6d)', () => {
  it('keeps a chapter that arrived while the answer was on its way, and the selection and editor on it', async () => {
    await openOnce();
    await fc.assert(
      fc.asyncProperty(chapterSources, fc.nat(), async (content, pick) => {
        const answer = deferred<WorkspaceSnapshot>();
        mocks.workspace.mockReturnValueOnce(answer.promise);
        const refreshing = loadWorkspace();
        await flush();

        pushEvent!({ type: 'files', changed: [file('02-new.md', content)], removed: [], git: null });
        const chapter = parseChapter({ path: '02-new.md', content });
        const section = chapter.sections[pick % chapter.sections.length];
        setState({ selectedRef: section.ref, editingRef: section.ref, rawChapterKey: '02-new' });

        answer.resolve(snapshot([file('01-one.md', ONE)]));
        await refreshing;
        await flush();

        expect(getState().spec.chapterByKey.has('02-new')).toBe(true);
        expect(getState()).toMatchObject({ selectedRef: section.ref, editingRef: section.ref, rawChapterKey: '02-new' });
        return true;
      }),
      { numRuns: 20 }
    );
  });

  it('does not lay an event from before the runs were asked for over their answer', async () => {
    await openOnce();
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom<RunStatus>('running', 'queued', 'failed', 'cancelled'), { minLength: 1, maxLength: 3 }), async (statuses) => {
        const answer = deferred<WorkspaceSnapshot>();
        const runsAnswer = deferred<Run[]>();
        mocks.workspace.mockReturnValueOnce(answer.promise);
        mocks.runs.mockReturnValueOnce(runsAnswer.promise);
        const refreshing = loadWorkspace();
        await flush();

        for (const status of statuses) pushEvent!({ type: 'run', run: makeRun({ id: 'R', status }) });
        answer.resolve(snapshot([file('01-one.md', ONE)]));
        await flush();

        runsAnswer.resolve([makeRun({ id: 'R', status: 'succeeded', endReason: 'completed' })]);
        await refreshing;
        await flush();

        expect(getState().runs.filter((run) => run.id === 'R').map((run) => run.status)).toEqual(['succeeded']);
        return true;
      }),
      { numRuns: 20 }
    );
  });
});

describe('keep an open run open across a runs refresh, and count a closed stream as a gap (9f2e836)', () => {
  it('reads the workspace again when a stream that was up stopped by any means, and not when it never came up', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.constantFrom<'drop' | 'close'>('drop', 'close'), async (everUp, stop) => {
        resetSession();
        resetState();
        await loadWorkspace();
        connect();
        await flush();
        if (everUp) {
          pushStatus!(true);
          await flush();
        }
        const readsBefore = mocks.workspace.mock.calls.length;

        if (stop === 'drop') {
          pushStatus!(false);
        } else {
          connect()();
        }
        await flush();

        connect();
        await flush();
        pushStatus!(true);
        await flush();
        await flush();

        expect(mocks.workspace.mock.calls.length).toBe(readsBefore + (everUp ? 1 : 0));
        return true;
      }),
      { numRuns: 12 }
    );
  });

  it('keeps a run open that was started while the list of runs was on its way, and drops one that is in neither', async () => {
    await openOnce();
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<RunStatus>('running', 'queued', 'succeeded', 'failed'), async (status) => {
        const answer = deferred<Run[]>();
        mocks.runs.mockReturnValueOnce(answer.promise);
        const refreshing = loadRunsAndAgents();
        await flush();

        const started = makeRun({ id: 'NEW', status });
        pushEvent!({ type: 'run', run: started });
        setState((s) => ({ runs: [started, ...s.runs.filter((run) => run.id !== 'NEW')], openRunId: 'NEW', compareIds: ['NEW', 'GONE'] }));

        answer.resolve([makeRun({ id: 'OLD', status: 'succeeded', endReason: 'completed' })]);
        await refreshing;
        await flush();

        expect(getState().openRunId).toBe('NEW');
        expect(getState().compareIds).toEqual(['NEW']);
        expect(getState().runs.some((run) => run.id === 'NEW')).toBe(true);
        expect(getState().runs.some((run) => run.id === 'OLD')).toBe(true);
        return true;
      }),
      { numRuns: 12 }
    );
  });

  it('settles a wait on the session even when the workspace was never asked for', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (loaded) => {
        resetSession();
        resetState();
        if (loaded) await loadWorkspace();
        const waiting = loadRunsAndAgents();
        const settled = await Promise.race([
          waiting.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
        ]);
        expect(settled).toBe(true);
        return true;
      }),
      { numRuns: 8 }
    );
  });
});

describe('a run is shown for what it is, and a failed read is said (2e7c577)', () => {
  it('says why the record of runs could not be read, and reads it again when the server answers', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('The server is busy', 'The socket closed', 'No answer in time'), async (message) => {
        resetSession();
        resetState();
        mocks.workspace.mockResolvedValueOnce(snapshot([file('01-one.md', ONE)]));
        mocks.runs.mockRejectedValueOnce(new Error(message));
        mocks.agents.mockResolvedValueOnce([]);
        await loadWorkspace();

        expect(getState().runRecord).toEqual({ status: 'unread', reason: message });

        connect();
        await flush();
        pushStatus!(true);
        await flush();
        pushStatus!(false);
        await flush();
        mocks.workspace.mockResolvedValueOnce(snapshot([file('01-one.md', ONE)]));
        mocks.runs.mockResolvedValueOnce([makeRun({ id: 'R', status: 'succeeded', endReason: 'completed' })]);
        mocks.agents.mockResolvedValueOnce([]);
        pushStatus!(true);
        await flush();
        await flush();

        expect(getState().runRecord).toEqual({ status: 'read' });
        expect(getState().runs.map((run) => run.id)).toEqual(['R']);
        return true;
      }),
      { numRuns: 10 }
    );
  });
});
