import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'bun:test';
import { mocked } from '../mocks';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentInfo, Run, ScriptResult, SpecFileData, compileContext, hashText } from '../../core';
import { formatDateTime } from '../../lib/format';
import { loadWorkspace, resetSession } from '../../store/actions';
import { api } from '../../api/client';
import { RunsTab } from '../../features/margin/RunsTab';
import { RunDetail } from '../../features/margin/RunDetail';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      agents: vi.fn(),
      workspace: vi.fn(),
      runs: vi.fn(),
      runEvents: vi.fn(),
      runContext: vi.fn(),
      deleteRun: vi.fn(),
      startRuns: vi.fn(),
      runProposals: vi.fn(),
      resumeRun: vi.fn(),
      bringOutRun: vi.fn(),
    },
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SPEC = ['# Engine', '', '## Runs <!-- section:id="runs" -->', '', 'A run is one model.', ''].join('\n');
const REF = '01-engine#runs';

const AGENT: AgentInfo = {
  id: 'claude',
  label: 'Claude Code',
  available: true,
  version: '2.1.0',
  reason: null,
  models: [
    { id: 'model-a', label: 'model-a' },
    { id: 'model-b', label: 'model-b' },
  ],
  efforts: ['low', 'high'],
  defaultModel: null, isolation: 'off', isolationModes: ['off'], billingNote: null,
};

function makeRun(id: string, overrides: Partial<Run> = {}): Run {
  const revision = compileContext(getState().spec, REF, 'slice')?.revision ?? '';
  return {
    id,
    sectionRef: REF,
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: [REF],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: '2.1.0',
    model: 'model-a',
    resolvedModel: null,
    effort: null,
    command: ['claude', '-p'],
    sessionId: null,
    parentRunId: null,
    revision,
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: null,
    createdAt: '2026-11-14T06:15:02.000Z',
    startedAt: '2026-11-14T06:15:03.000Z',
    finishedAt: '2026-11-14T06:20:03.000Z',
    startCommit: 'abcdef1234567',
    startBranch: 'main',
    baseCommit: 'abcdef1234567',
    branch: 'sakuban/run-one',
    worktreePath: '/ws/.worktrees/run-one',
    worktreeRemoved: false,
    usage: {
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 50000,
      cacheWriteTokens: 800,
      costUsd: null,
      costIsEstimate: false,
      turns: 4,
      reasoningTokens: null,
      complete: true,
      byModel: {},
    },
    outcome: null,
    verdict: null,
    appliedAt: null,
    error: null,
    ...overrides,
  } as unknown as Run;
}

const section = () => getState().spec.sectionByRef.get(REF)!;

function check(overrides: Partial<ScriptResult> = {}): ScriptResult {
  return {
    command: ['npm', 'test'],
    startedAt: '2026-11-14T06:20:03.000Z',
    finishedAt: '2026-11-14T06:20:33.000Z',
    exitCode: 0,
    signal: null,
    passed: true,
    error: null,
    outputTail: 'all green',
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' }, runMode: 'execute' });
  setFiles([file('01-engine.md', SPEC)]);
  setState({ agentDiscovery: { status: 'ready', agents: [AGENT] }, runsAvailable: { available: true, reason: null }, runs: [] });
  mocked(api.runEvents).mockResolvedValue([]);
  mocked(api.runContext).mockResolvedValue({ context: 'The context text.' });
  mocked(api.deleteRun).mockResolvedValue({ ok: true });
  vi.spyOn(window, 'confirm').mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('RunsTab launcher', () => {
  it('explains failed discovery and retries through loading to an empty agent list', async () => {
    resetSession();
    setState({ agentDiscovery: { status: 'loading' } });
    mocked(api.workspace).mockResolvedValue({
      name: 'ws', root: '/ws', specDir: 'spec', files: getState().files, git: null, runMode: 'execute',
      runs: { available: true, reason: null },
    });
    mocked(api.runs).mockResolvedValue([]);
    mocked(api.agents).mockRejectedValueOnce(new Error('Agent discovery timed out'));
    await loadWorkspace();
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText('Could not check which agents are installed.').closest('.run-note')).toContainElement(view.getByText('Agent discovery timed out'));
    expect(getState().notices).toEqual([]);
    let finish!: (agents: AgentInfo[]) => void;
    mocked(api.agents).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(view.getByRole('button', { name: /try again/i }));
    expect(view.getByText('Looking for agents…')).toBeInTheDocument();
    finish([]);
    expect(await view.findByText(/No agent is installed on this machine/)).toBeInTheDocument();
    expect(api.agents).toHaveBeenCalledTimes(2);
  });

  it('renders the git instructions without backticks', () => {
    setState({ git: null, runsAvailable: { available: false, reason: 'Run `git init` here and make a first commit.' } });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.container.querySelector('.run-note')).toHaveTextContent('Run git init here and make a first commit.');
    expect(view.queryByRole('button', { name: /checkpoint/i })).not.toBeInTheDocument();
  });

  it('opens History when the first checkpoint can be made', () => {
    setState({
      git: { head: null, branch: 'main', dirtySpecFiles: ['01-engine.md'] },
      runsAvailable: { available: false, reason: 'Make a first commit.', blocker: 'no-commits' },
    });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    fireEvent.click(view.getByRole('button', { name: 'Open History to make a checkpoint' }));
    expect(getState().marginTab).toBe('history');
  });

  it('offers History only where a first checkpoint is what runs are waiting for', () => {
    const unborn = { head: null, branch: 'main', dirtySpecFiles: ['01-engine.md'] };
    setState({ git: unborn, runsAvailable: { available: false, reason: 'Another Sakuban server is managing runs for this workspace.', blocker: 'other-server' } });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.container.querySelector('.run-note')).toHaveTextContent('Another Sakuban server');
    expect(view.queryByRole('button', { name: /checkpoint/i })).not.toBeInTheDocument();
    view.unmount();

    setState({ git: { ...unborn, dirtySpecFiles: [] }, runsAvailable: { available: false, reason: 'Make a first commit.', blocker: 'no-commits' } });
    const clean = render(<RunsTab section={section()} readOnly={false} />);
    expect(clean.queryByRole('button', { name: /checkpoint/i })).not.toBeInTheDocument();
  });

  it('reports the scope the author chose', () => {
    const view = render(<RunsTab section={section()} readOnly={false} />);
    const slice = view.getByRole('radio', { name: 'Slice' });
    const chain = view.getByRole('radio', { name: 'Chain' });
    expect(slice).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(chain);
    expect(getState().scope).toBe('chain');
    expect(chain).toHaveAttribute('aria-checked', 'true');
    expect(slice).toHaveAttribute('aria-checked', 'false');
  });

  it('toggles a model chip and shows its pressed state', () => {
    const view = render(<RunsTab section={section()} readOnly={false} />);
    const chip = view.getByRole('button', { name: 'model-a' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the start button disabled until a model is ticked', () => {
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Choose a model to run' })).toBeDisabled();
    fireEvent.click(view.getByRole('button', { name: 'model-b' }));
    expect(view.getByRole('button', { name: 'Run on 1 model' })).toBeEnabled();
    expect(api.startRuns).not.toHaveBeenCalled();
  });

  it('says that reading mode is on where the launcher was', () => {
    setState({ runMode: 'execute' });
    const view = render(<RunsTab section={section()} readOnly />);
    expect(view.getByText(/Reading mode is on, so nothing can be started or changed/)).toBeInTheDocument();
    expect(view.queryByText('Slice')).not.toBeInTheDocument();
  });

  it('says so when the record of runs could not be read', () => {
    setState({ runMode: 'execute', runRecord: { status: 'unread', reason: 'The server did not answer.' } });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText(/The record of runs could not be read: The server did not answer\./)).toBeInTheDocument();
    expect(view.queryByText('No runs yet')).not.toBeInTheDocument();
    expect(view.queryByText(/Nothing has been run against this section/)).not.toBeInTheDocument();
  });
});

describe('RunsTab run list', () => {
  it('marks a ticked run without opening it', () => {
    setState({ runs: [makeRun('20261114-061502000-aaaaaa')] });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    const row = view.getByRole('checkbox', { name: /Compare/ }).closest('.run-row')!;
    expect(row).toHaveAttribute('data-ticked', 'false');
    fireEvent.click(view.getByRole('checkbox', { name: /Compare/ }));
    expect(row).toHaveAttribute('data-ticked', 'true');
    expect(getState().compareIds).toEqual(['20261114-061502000-aaaaaa']);
    expect(getState().openRunId).toBeNull();
  });

  it('enables Compare once two runs are ticked', () => {
    setState({ runs: [makeRun('run-1'), makeRun('run-2', { createdAt: '2026-11-14T07:00:00.000Z' })] });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    const boxes = view.getAllByRole('checkbox', { name: /Compare/ });
    fireEvent.click(boxes[0]);
    expect(view.queryByRole('button', { name: /^Compare \d/ })).toBeNull();
    fireEvent.click(boxes[1]);
    expect(view.getByRole('button', { name: 'Compare 2' })).toBeEnabled();
  });

  it('says a single queued or running run works from the version it started with, and that edits now are kept', () => {
    setState({ runs: [makeRun('run-1', { status: 'running', finishedAt: null, endReason: null })] });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    const note = view.getByText(/works from the version it started with/);
    expect(note.textContent).toContain('Edits you make now are kept');
    expect(note.textContent).toContain('only lines you both changed ask you to choose');
  });

  it('says the same for several runs at once, and nothing once they have stopped', () => {
    setState({ runs: [makeRun('run-1', { status: 'running', finishedAt: null, endReason: null }), makeRun('run-2', { status: 'queued', startedAt: null, finishedAt: null, endReason: null }) ] });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText(/2 runs on this section work from the version they started with/)).toBeInTheDocument();
    cleanup();
    setState({ runs: [makeRun('run-3')] });
    const stopped = render(<RunsTab section={section()} readOnly={false} />);
    expect(stopped.queryByText(/from the version (it|they) started with/)).toBeNull();
  });
});

describe('RunDetail', () => {
  it('switches between tabs and shows the panel of the chosen one', async () => {
    const run = makeRun('run-1', { outcome: { summary: 'Wrote the runs section.', files: [], specFiles: [], commits: [], added: 0, removed: 0, headCommit: null } as never });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    expect(view.getByText('Wrote the runs section.')).toBeInTheDocument();

    fireEvent.click(view.getByRole('tab', { name: 'Context' }));
    expect(view.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(view.getByText('The context text.')).toBeInTheDocument());
    expect(view.queryByText('Wrote the runs section.')).toBeNull();
  });

  it('asks before deleting, and keeps the run when the question is declined', async () => {
    const run = makeRun('run-1');
    const view = render(<RunDetail run={run} readOnly={false} />);
    fireEvent.click(view.getByRole('button', { name: 'Delete' }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(mocked(window.confirm).mock.calls[0][0]).toContain('Delete this run?');
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(api.deleteRun).not.toHaveBeenCalled();
  });

  it('finds a copy button by its name', () => {
    const view = render(<RunDetail run={makeRun('run-1')} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Copy the branch name' })).toBeInTheDocument();
  });
});

describe('RunDetail ending and resume', () => {
  const LIMITED = { status: 'failed', endReason: 'usage-limit', sessionId: 'session-1', resetsAt: '2026-11-14T09:00:00.000Z' } as const;

  it('says the run stopped on a usage limit, and when the limit resets', () => {
    setState({ runs: [] });
    const view = render(<RunDetail run={makeRun('run-1', LIMITED)} readOnly={false} />);
    expect(view.getByText('· Usage limit')).toBeInTheDocument();
    expect(view.getByText(`The limit resets ${formatDateTime(LIMITED.resetsAt)}.`)).toBeInTheDocument();
  });

  it('says so when the agent did not say when the limit resets', () => {
    const view = render(<RunDetail run={makeRun('run-1', { ...LIMITED, resetsAt: null })} readOnly={false} />);
    expect(view.getByText('The agent did not say when the limit resets.')).toBeInTheDocument();
  });

  it('offers Resume for a run that stopped and whose specification has not changed, and opens the run it makes', async () => {
    const run = makeRun('run-1', LIMITED);
    const resumed = makeRun('run-2', { parentRunId: 'run-1', continuation: 'resume', status: 'running', endReason: null } as never);
    mocked(api.resumeRun).mockResolvedValue({ run: resumed });
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);

    fireEvent.click(view.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(getState().openRunId).toBe('run-2'));
    expect(api.resumeRun).toHaveBeenCalledWith('run-1');
    expect(view.queryByRole('button', { name: 'Continue with spec changes' })).toBeNull();
  });

  it('offers Continue, and not Resume, once the specification has changed', () => {
    const view = render(<RunDetail run={makeRun('run-1', { ...LIMITED, revision: 'an-older-revision' })} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Continue with spec changes' })).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('offers neither for a run whose session was never saved, or whose agent never started', () => {
    const unsaved = render(
      <RunDetail run={makeRun('run-1', { ...LIMITED, sessionSaved: false, revision: 'an-older-revision' })} readOnly={false} />
    );
    expect(unsaved.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(unsaved.queryByRole('button', { name: 'Continue with spec changes' })).toBeNull();
    unsaved.unmount();
    const neverStarted = render(
      <RunDetail run={makeRun('run-2', { ...LIMITED, startedAt: null, revision: 'an-older-revision' })} readOnly={false} />
    );
    expect(neverStarted.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(neverStarted.queryByRole('button', { name: 'Continue with spec changes' })).toBeNull();
  });

  it('offers neither for a cancelled run whose worktree was removed', () => {
    const view = render(
      <RunDetail run={makeRun('run-1', { status: 'cancelled', endReason: 'cancelled', sessionId: 'session-1', worktreeRemoved: true })} readOnly={false} />
    );
    expect(view.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Continue with spec changes' })).toBeNull();
  });

  it('offers no Resume in read-only mode', () => {
    const view = render(<RunDetail run={makeRun('run-1', LIMITED)} readOnly />);
    expect(view.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('shows Stop and no verdict while the check runs, and says it is running', () => {
    const run = makeRun('run-1', { status: 'succeeded', endReason: 'completed', check: check({ finishedAt: null, exitCode: null, passed: false }) });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(view.getByText('Running…')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Adopted' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('measures the duration to when the agent exited, not to when the run was finished', () => {
    const run = makeRun('run-1', {
      status: 'succeeded',
      endReason: 'completed',
      startedAt: '2026-11-14T01:00:01.000Z',
      agentExitedAt: '2026-11-14T01:01:01.000Z',
      finishedAt: '2026-11-14T01:02:15.000Z',
    } as never);
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByText(/Slice · 1m 00s/)).toBeInTheDocument();
  });

  it('shows the setup and check results, with their output on request', async () => {
    const user = userEvent.setup();
    const run = makeRun('run-1', { status: 'succeeded', endReason: 'completed', setup: check({ command: ['npm', 'ci'], outputTail: 'installed' }), check: check() });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByText('Setup')).toBeInTheDocument();
    expect(view.getByText('npm ci')).toBeInTheDocument();
    expect(view.getAllByText('Passed')).toHaveLength(2);
    expect(view.queryByText('all green')).toBeNull();

    await user.click(view.getAllByRole('button', { name: 'Show output' })[1]);
    expect(view.getByText('all green')).toBeInTheDocument();
  });

  it('says what a failed check exited with', () => {
    const run = makeRun('run-1', { status: 'succeeded', endReason: 'completed', check: check({ passed: false, exitCode: 2 }) });
    expect(render(<RunDetail run={run} readOnly={false} />).getByText('Failed (exit 2)')).toBeInTheDocument();
  });

  it('calls a continuation that resumes its parent "Resumes"', () => {
    const parent = makeRun('run-1', LIMITED);
    const child = makeRun('run-2', { parentRunId: 'run-1', continuation: 'resume', status: 'succeeded', endReason: 'completed' } as never);
    setState({ runs: [parent, child] });
    const view = render(<RunDetail run={child} readOnly={false} />);
    expect(view.getByText('Resumes')).toBeInTheDocument();
    expect(view.queryByText('Continues')).toBeNull();
  });
});

describe('RunsTab ending and check', () => {
  it('lists why a failed run failed, and its check as words', () => {
    setState({
      runs: [
        makeRun('run-1', { status: 'failed', endReason: 'usage-limit', sessionId: 'session-1', check: check() }),
        makeRun('run-2', { status: 'succeeded', endReason: 'completed', check: check({ passed: false, exitCode: 1 }), createdAt: '2026-11-14T07:00:00.000Z' }),
        makeRun('run-3', { status: 'succeeded', endReason: 'completed', check: check({ finishedAt: null, exitCode: null }), createdAt: '2026-11-14T08:00:00.000Z' }),
      ],
    });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText('· Usage limit')).toBeInTheDocument();
    expect(view.getByText('Check passed')).toBeInTheDocument();
    expect(view.getByText('Check failed')).toBeInTheDocument();
    expect(view.getByText('Checking…')).toBeInTheDocument();
  });
});

describe('bringing a stranded run’s work out again', () => {
  const STRANDED = {
    status: 'failed',
    endReason: 'bring-out-failed',
    isolation: { mode: 'sandbox', sandbox: 'sakuban-20260101-000000000-abcdef' },
    error: 'The work could not be brought out of its sandbox: the daemon said no. It is kept there; continuing the run, or bringing it out again, tries again.',
    agentEnding: { status: 'succeeded', endReason: 'completed', error: null },
  } as const;

  function Detail({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
    const run = useApp((s) => s.runs.find((r) => r.id === id));
    return run ? <RunDetail run={run} readOnly={readOnly} /> : null;
  }

  it('offers the control, and shows the run’s own ending once the work comes out', async () => {
    const run = makeRun('run-1', STRANDED as never);
    setState({ runs: [run] });
    mocked(api.bringOutRun).mockResolvedValue(makeRun('run-1', { status: 'succeeded', endReason: 'completed' }));
    const view = render(<Detail id="run-1" />);

    fireEvent.click(view.getByRole('button', { name: 'Bring the work out again' }));
    await waitFor(() => expect(api.bringOutRun).toHaveBeenCalledWith('run-1'));
    await waitFor(() => expect(view.queryByRole('button', { name: /Bring the work out again|Try bringing it out again/ })).toBeNull());
    expect(getState().runs[0].status).toBe('succeeded');
    expect(view.getByText('Succeeded')).toBeInTheDocument();
    expect(view.queryByText(/could not be brought out/)).toBeNull();
  });

  it('offers the attempt again when the work still does not come out', async () => {
    const run = makeRun('run-1', STRANDED as never);
    setState({ runs: [run] });
    mocked(api.bringOutRun).mockResolvedValue({
      ...run,
      error: 'The work could not be brought out of its sandbox: the volume is still there. It is kept there; bringing it out again may work.',
    });
    const view = render(<Detail id="run-1" />);

    fireEvent.click(view.getByRole('button', { name: 'Bring the work out again' }));
    await waitFor(() => expect(view.getByRole('button', { name: 'Try bringing it out again' })).toBeInTheDocument());
    expect(getState().runs[0].error).toContain('bringing it out again may work');
  });

  it('is not offered in a copy that only reads runs', () => {
    setState({ runs: [makeRun('run-1', STRANDED as never)], runMode: 'read-only' });
    const view = render(<Detail id="run-1" />);
    expect(view.queryByRole('button', { name: /work out|bringing it out/i })).toBeNull();
  });

  it('is not offered once a continuation that started holds the place', () => {
    const parent = makeRun('run-1', STRANDED as never);
    const child = makeRun('run-2', { parentRunId: 'run-1', startedAt: '2026-11-14T07:00:00.000Z' } as never);
    setState({ runs: [parent, child] });
    const view = render(<Detail id="run-1" />);
    expect(view.queryByRole('button', { name: /work out|bringing it out/i })).toBeNull();
  });

  it('is offered when the continuation never started, so nothing else can bring the work out', () => {
    const parent = makeRun('run-1', STRANDED as never);
    const child = makeRun('run-2', { parentRunId: 'run-1', status: 'failed', startedAt: null } as never);
    setState({ runs: [parent, child] });
    const view = render(<Detail id="run-1" />);
    expect(view.getByRole('button', { name: 'Bring the work out again' })).toBeInTheDocument();
  });
});
