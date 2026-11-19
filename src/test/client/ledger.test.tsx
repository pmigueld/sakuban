import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Run, SpecFileData, emptyUsage, hashText } from '../../core';
import { api } from '../../api/client';
import { LedgerView } from '../../features/ledger/LedgerView';
import { formatCost, formatTokens, plural } from '../../lib/format';
import { RUN_STATUS_LABEL } from '../../lib/runs';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return { ...actual, api: { ...actual.api, worktrees: vi.fn(), branches: vi.fn(), branchProposals: vi.fn() } };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SPEC = [
  file('01-engine.md', '# Engine\n\n## Runs\n\nA run uses a worktree.\n\n## Usage\n\nTokens are counted.'),
  file('02-interface.md', '# Interface\n\n## Margin\n\nThe margin.'),
];

function makeRun(overrides: Partial<Run> & { id: string }): Run {
  return {
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: '2.1.322',
    model: 'fable',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'rev-a',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
    createdAt: '2026-11-14T01:00:00.000Z',
    startedAt: '2026-11-14T01:00:01.000Z',
    finishedAt: '2026-11-14T01:02:15.000Z',
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: `sakuban/${overrides.id}`,
    worktreePath: `/tmp/wt/${overrides.id}`,
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: 0,
    ...overrides,
  } as Run;
}

// Newest first in the table: r3, r2, r1.
const RUNS: Run[] = [
  makeRun({
    id: 'r1',
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    createdAt: '2026-11-14T01:00:00.000Z',
    usage: { ...emptyUsage(), inputTokens: 1200, outputTokens: 300, costUsd: 0.5, complete: true },
  }),
  makeRun({
    id: 'r2',
    sectionRef: '02-interface#margin',
    sectionTitle: 'Margin',
    status: 'failed',
    createdAt: '2026-11-14T02:00:00.000Z',
    usage: { ...emptyUsage(), inputTokens: 800, outputTokens: 100, costUsd: 0.25, complete: true },
  }),
  makeRun({
    id: 'r3',
    sectionRef: '01-engine#usage',
    sectionTitle: 'Usage',
    model: 'opus',
    createdAt: '2026-11-14T03:00:00.000Z',
    usage: { ...emptyUsage(), cacheReadTokens: 5000, costUsd: null, complete: true },
  }),
];

/** The row that lists a run, found by its branch, which is unique to it. */
const rowOf = (id: string) => screen.getByText(`sakuban/${id}`).closest('tr') as HTMLElement;
const listedIds = (container: HTMLElement) =>
  // The copy button's tooltip text follows the branch name in the cell, so match the id's own shape.
  [...container.querySelectorAll<HTMLElement>('tbody tr')].map((row) => /sakuban\/(r\d+)/.exec(row.textContent ?? '')?.[1]);
/** The footer's cells in order: label, input, output, cache read, cache write, cost, changed. */
const totals = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('tfoot td')].map((cell) => cell.textContent);

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' }, runsAvailable: { available: true, reason: null } });
  setFiles(SPEC);
  setState({ runs: RUNS });
  vi.mocked(api.worktrees).mockResolvedValue([]);
  vi.mocked(api.branches).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LedgerView', () => {
  it('lists the runs in the store, newest first, with a total', async () => {
    const view = render(<LedgerView readOnly={false} />);
    expect(listedIds(view.container)).toEqual(['r3', 'r2', 'r1']);
    expect(view.getByText(`${plural(3, 'run')} shown.`, { exact: false })).toBeInTheDocument();
    expect(totals(view.container)[0]).toBe(`Total of ${plural(3, 'run')}`);
    await waitFor(() => expect(view.getByText('None. This workspace is not a git repository.')).toBeInTheDocument());
  });

  it('adds up the token counts and cost of the runs shown', () => {
    const view = render(<LedgerView readOnly={false} />);
    const [, input, output, cacheRead, cacheWrite, cost] = totals(view.container);
    expect(input).toBe(formatTokens(1200 + 800));
    expect(output).toBe(formatTokens(300 + 100));
    expect(cacheRead).toBe(formatTokens(5000));
    expect(cacheWrite).toBe('—');
    expect(cost).toBe(formatCost(0.5 + 0.25));
  });

  it('narrows the list by status and restores it with "Any status"', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly={false} />);

    await user.click(view.getByRole('combobox', { name: 'Filter by status' }));
    await user.click(await screen.findByRole('option', { name: RUN_STATUS_LABEL.failed }));
    expect(listedIds(view.container)).toEqual(['r2']);
    expect(totals(view.container)[1]).toBe(formatTokens(800));

    await user.click(view.getByRole('combobox', { name: 'Filter by status' }));
    await user.click(await screen.findByRole('option', { name: 'Any status' }));
    expect(listedIds(view.container)).toEqual(['r3', 'r2', 'r1']);
  });

  it('narrows the list by chapter and restores it with "Any chapter"', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly={false} />);

    await user.click(view.getByRole('combobox', { name: 'Filter by chapter' }));
    await user.click(await screen.findByRole('option', { name: 'Interface' }));
    expect(listedIds(view.container)).toEqual(['r2']);

    await user.click(view.getByRole('combobox', { name: 'Filter by chapter' }));
    await user.click(await screen.findByRole('option', { name: 'Any chapter' }));
    expect(listedIds(view.container)).toEqual(['r3', 'r2', 'r1']);
  });

  it('opens a run when its row is clicked', async () => {
    const user = userEvent.setup();
    render(<LedgerView readOnly={false} />);
    await user.click(rowOf('r2'));
    expect(getState().openRunId).toBe('r2');
    expect(getState().view).toBe('document');
  });

  it('opens a run from the keyboard: the row takes focus and Enter opens it', async () => {
    const user = userEvent.setup();
    render(<LedgerView readOnly={false} />);
    rowOf('r1').focus();
    expect(rowOf('r1')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(getState().openRunId).toBe('r1');
  });
});

describe('LedgerView endings and checks', () => {
  const check = (passed: boolean) =>
    ({
      command: ['npm', 'test'],
      startedAt: '2026-11-14T01:03:00.000Z',
      finishedAt: '2026-11-14T01:03:20.000Z',
      exitCode: passed ? 0 : 1,
      signal: null,
      passed,
      error: null,
      outputTail: '',
    }) as Run['check'];

  it('says why each failed run failed, and whether its check passed', () => {
    setState({
      runs: [
        makeRun({ id: 'c1', status: 'failed', endReason: 'usage-limit', createdAt: '2026-11-14T05:00:00.000Z', check: check(true) }),
        makeRun({ id: 'c2', status: 'succeeded', endReason: 'completed', createdAt: '2026-11-14T04:00:00.000Z', check: check(false) }),
        makeRun({ id: 'c3', status: 'succeeded', endReason: 'completed', createdAt: '2026-11-14T03:00:00.000Z', check: null }),
      ],
    });
    const view = render(<LedgerView readOnly={false} />);
    expect(rowOf('c1')).toHaveTextContent('· Usage limit');
    expect(rowOf('c1')).toHaveTextContent('Check passed');
    expect(rowOf('c2')).toHaveTextContent('Check failed');
    expect(rowOf('c2')).not.toHaveTextContent('· Usage limit');
    expect(rowOf('c3')).not.toHaveTextContent('Check');
    expect(view.getAllByText(/Check/)).toHaveLength(2);
  });

  it('times a run to when its agent exited', () => {
    setState({
      runs: [makeRun({ id: 'c1', startedAt: '2026-11-14T01:00:01.000Z', agentExitedAt: '2026-11-14T01:01:01.000Z', finishedAt: '2026-11-14T01:02:15.000Z' })],
    });
    const view = render(<LedgerView readOnly={false} />);
    expect(rowOf('c1').querySelectorAll('td')[4]).toHaveTextContent('1m 00s');
  });
});
