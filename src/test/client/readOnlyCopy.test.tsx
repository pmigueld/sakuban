import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { AgentInfo, Run, SpecFileData, compileContext, hashText } from '../../core';
import { api } from '../../api/client';
import { CompareView } from '../../features/compare/CompareView';
import { RunDetail } from '../../features/margin/RunDetail';
import { RunsTab } from '../../features/margin/RunsTab';
import { ISOLATION_EXPLAINED } from '../../lib/isolation';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { ...actual.api, runEvents: vi.fn(), runContext: vi.fn(), runProposals: vi.fn(), runDiff: vi.fn() },
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SPEC = ['# Engine', '', '## Runs <!-- section:id="runs" -->', '', 'A run is one model.', ''].join('\n');
const REF = '01-engine#runs';
const PROPOSED = SPEC.replace('A run is one model.', 'A run is one model working in its own worktree.');

const CLAUDE: AgentInfo = {
  id: 'claude',
  label: 'Claude Code',
  available: true,
  version: '2.1.0',
  reason: null,
  models: [{ id: 'model-a', label: 'model-a' }],
  efforts: [],
  defaultModel: null,
  isolation: 'off',
  isolationModes: ['off'],
  billingNote: null,
};

const PI: AgentInfo = {
  id: 'pi',
  label: 'Pi',
  available: true,
  version: '1.5.2',
  reason: null,
  models: [{ id: 'pi-model', label: 'pi-model' }],
  efforts: [],
  defaultModel: null,
  isolation: 'container',
  isolationModes: ['off', 'container'],
  billingNote: 'A Claude subscription used through Pi draws on paid extra usage, not on your plan.',
};

const SANDBOX: AgentInfo = {
  id: 'claude-sandbox',
  label: 'Claude Code in a sandbox',
  available: false,
  version: null,
  reason: 'Docker is not running. Start Docker Desktop, then sign in to the sandbox tool and try again.',
  models: [],
  efforts: [],
  defaultModel: null,
  isolation: 'sandbox',
  isolationModes: ['off', 'sandbox'],
  billingNote: null,
};

/** A run made against the section, built from the store's own revision so that it is current. */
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
    sessionId: 'session-1',
    parentRunId: null,
    revision,
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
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
    isolation: null,
    ...overrides,
  } as unknown as Run;
}

/** A run that stopped on a usage limit, whose specification has since changed: Continue is what it offers. */
const STALE_STOPPED: Partial<Run> = {
  status: 'failed',
  endReason: 'usage-limit',
  resetsAt: null,
  revision: 'an-older-revision',
  outcome: {
    summary: 'Wrote the runs section.',
    files: [{ path: '01-engine.md', status: 'modified', added: 2, removed: 1, binary: false }],
    specFiles: [],
    commits: [],
    added: 2,
    removed: 1,
    headCommit: null,
  } as never,
};

beforeEach(() => {
  localStorage.clear();
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' }, runMode: 'read-only' });
  setFiles([file('01-engine.md', SPEC)]);
  setState({ agents: [CLAUDE], runsAvailable: { available: true, reason: null }, runs: [] });
  vi.mocked(api.runEvents).mockResolvedValue([]);
  vi.mocked(api.runContext).mockResolvedValue({ context: 'The context text.' });
  vi.mocked(api.runDiff).mockResolvedValue({ diff: '', files: [] });
  vi.mocked(api.runProposals).mockResolvedValue({ files: [{ path: '01-engine.md', base: SPEC, proposed: PROPOSED }] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const section = () => getState().spec.sectionByRef.get(REF)!;

describe('the Runs tab in a copy that only reads runs', () => {
  it('replaces the launcher with one line, and keeps the runs listed', () => {
    setState({ runs: [makeRun('run-1')] });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(
      view.getByText('Agents run from the Sakuban desktop app. This copy shows runs but does not start them.')
    ).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'model-a' })).toBeNull();
    expect(view.queryByRole('button', { name: /Run on|Choose a model to run/ })).toBeNull();
    expect(view.container.querySelectorAll('.run-row')).toHaveLength(1);
  });

  it('keeps the launcher in a copy that starts agents', () => {
    setState({ runMode: 'execute' });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByRole('button', { name: 'model-a' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Choose a model to run' })).toBeInTheDocument();
  });
});

describe('the run detail in a copy that only reads runs', () => {
  it('offers none of the controls that change a run, and keeps the ones that read', async () => {
    const run = makeRun('run-1', STALE_STOPPED);
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);

    for (const name of ['Resume', 'Continue with spec changes', 'Adopted', 'Rejected', 'Remove worktree', 'Delete']) {
      expect(view.queryByRole('button', { name })).toBeNull();
    }
    expect(view.getByRole('button', { name: 'Copy the branch name' })).toBeInTheDocument();

    fireEvent.click(view.getByRole('tab', { name: /Changes/ }));
    expect(view.queryByRole('button', { name: /Apply to/ })).toBeNull();
    expect(view.getByText('01-engine.md')).toBeInTheDocument();

    fireEvent.click(view.getByRole('tab', { name: 'Context' }));
    await waitFor(() => expect(view.getByText('The context text.')).toBeInTheDocument());
  });

  it('offers no Stop while the run is going', () => {
    const run = makeRun('run-1', { status: 'running', endReason: null, finishedAt: null });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('offers no accepting or declining of a run’s proposals, but shows each one compared with the text', async () => {
    const run = makeRun('run-1', { outcome: { summary: 'Edited.', files: [], specFiles: [{ path: '01-engine.md', status: 'modified', added: 1, removed: 1, binary: false }], commits: [], added: 0, removed: 0, headCommit: 'abc' } as never });
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);
    fireEvent.click(view.getByRole('tab', { name: 'Proposals' }));
    await waitFor(() => expect(view.container.querySelector('[data-proposal]')).not.toBeNull());
    expect(view.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Decline' })).toBeNull();
  });

  it('offers the same controls in a copy that starts agents', () => {
    setState({ runMode: 'execute' });
    const run = makeRun('run-1', STALE_STOPPED);
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Continue with spec changes' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Adopted' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Rejected' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Remove worktree' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });
});

describe('Compare in a copy that only reads runs', () => {
  it('shows each run without the verdict buttons, and keeps leaving the comparison', () => {
    const first = makeRun('run-1', { agentLabel: 'Claude Code', model: 'model-a', outcome: null });
    const second = makeRun('run-2', { agentLabel: 'Claude Code', model: 'model-b', outcome: null });
    setState({ view: 'compare', runs: [first, second], compareIds: ['run-1', 'run-2'], selectedRef: REF });
    const view = render(<CompareView />);
    expect(view.getByText('Claude Code · model-a')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Adopted' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Rejected' })).toBeNull();
    expect(view.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
  });
});

describe('isolation', () => {
  it('says in a word how each agent is isolated, with the longer account on hover', () => {
    setState({ agents: [CLAUDE, PI], runMode: 'execute' });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText('on your machine')).toHaveAttribute('title', ISOLATION_EXPLAINED.off);
    expect(view.getByText('tools in a container')).toHaveAttribute('title', ISOLATION_EXPLAINED.container);
  });

  it('shows an agent’s billing note beside it', () => {
    setState({ agents: [PI], runMode: 'execute' });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText(PI.billingNote!)).toBeInTheDocument();
  });

  it('shows the whole reason an agent is unavailable, with the word for its isolation', () => {
    setState({ agents: [SANDBOX], runMode: 'execute' });
    const view = render(<RunsTab section={section()} readOnly={false} />);
    expect(view.getByText('in a sandbox')).toBeInTheDocument();
    expect(view.getByText(SANDBOX.reason!)).toBeInTheDocument();
  });

  it('names the volume an isolated run lives in, with a copy button', () => {
    const run = makeRun('run-1', { isolation: { mode: 'container', volume: 'sakuban-run-1', image: 'node:24-bookworm' } as never });
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByText('tools in a container')).toBeInTheDocument();
    expect(view.getByText('sakuban-run-1')).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Copy the volume name' })).toBeInTheDocument();
  });

  it('names the sandbox an isolated run lives in, with a copy button', () => {
    const run = makeRun('run-1', { isolation: { mode: 'sandbox', sandbox: 'sakuban-run-1-sb' } as never });
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByText('in a sandbox')).toBeInTheDocument();
    expect(view.getByText('sakuban-run-1-sb')).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Copy the sandbox name' })).toBeInTheDocument();
  });

  it('says a run on the machine is on the machine, with nothing to copy', () => {
    const run = makeRun('run-1');
    setState({ runs: [run] });
    const view = render(<RunDetail run={run} readOnly={false} />);
    expect(view.getByText('on your machine')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: /Copy the (volume|sandbox) name/ })).toBeNull();
  });
});
