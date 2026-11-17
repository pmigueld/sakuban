import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { AgentInfo, Run, SpecFileData, compileContext, hashText } from '../../core';
import { api } from '../../api/client';
import { RunsTab } from '../../features/margin/RunsTab';
import { RunDetail } from '../../features/margin/RunDetail';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { ...actual.api, runEvents: vi.fn(), runContext: vi.fn(), deleteRun: vi.fn(), startRuns: vi.fn(), runProposals: vi.fn() },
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
  defaultModel: null,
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

beforeEach(() => {
  localStorage.clear();
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-engine.md', SPEC)]);
  setState({ agents: [AGENT], runsAvailable: { available: true, reason: null }, runs: [] });
  vi.mocked(api.runEvents).mockResolvedValue([]);
  vi.mocked(api.runContext).mockResolvedValue({ context: 'The context text.' });
  vi.mocked(api.deleteRun).mockResolvedValue({ ok: true });
  vi.spyOn(window, 'confirm').mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('RunsTab launcher', () => {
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
    expect(vi.mocked(window.confirm).mock.calls[0][0]).toContain('Delete this run?');
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(api.deleteRun).not.toHaveBeenCalled();
  });

  it('finds a copy button by its name', () => {
    const view = render(<RunDetail run={makeRun('run-1')} readOnly={false} />);
    expect(view.getByRole('button', { name: 'Copy the branch name' })).toBeInTheDocument();
  });
});
