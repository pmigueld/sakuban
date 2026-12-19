import { afterEach, beforeEach, describe, expect, it, mock, vi } from 'bun:test';
import { mocked } from '../mocks';
import { act, cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Run, SpecFileData, emptyUsage, hashText } from '../../core';
import { api } from '../../api/client';
import { CompareView } from '../../features/compare/CompareView';
import { getState, resetState, setFiles, setState } from '../../store/store';

const real = { ...(await import('../../api/client')) };
mock.module('../../api/client', () => ({ ...real, api: { ...real.api, runDiff: vi.fn() } }));

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SPEC = [file('01-engine.md', '# Engine\n\n## Runs\n\nA run uses a worktree per model.')];

const change = (path: string, added: number) => ({ path, status: 'modified' as const, added, removed: 1, binary: false });

function makeRun(overrides: Partial<Run> & { id: string }): Run {
  return {
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: ['01-engine#runs'],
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

const FABLE = makeRun({
  id: 'r1',
  model: 'fable',
  usage: { ...emptyUsage(), inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50000, cacheWriteTokens: 3000, costUsd: 0.4, turns: 4, complete: true },
  outcome: {
    summary: 'Wrote the runs section.',
    commits: [],
    files: [change('src/engine.ts', 3), change('src/runs.ts', 2)],
    specFiles: [],
    added: 5,
    removed: 2,
    headCommit: 'b'.repeat(40),
  },
});

const OPUS = makeRun({
  id: 'r2',
  model: 'opus',
  usage: { ...emptyUsage(), inputTokens: 2000, outputTokens: 900, cacheReadTokens: 20000, cacheWriteTokens: 1000, costUsd: 0.9, turns: 6, complete: true },
  outcome: {
    summary: 'Wrote it differently.',
    commits: [],
    files: [change('src/engine.ts', 8)],
    specFiles: [],
    added: 8,
    removed: 1,
    headCommit: 'c'.repeat(40),
  },
});

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles(SPEC);
  setState({ view: 'compare', runs: [FABLE, OPUS], compareIds: ['r1', 'r2'], selectedRef: '01-engine#runs' });
  mocked(api.runDiff).mockResolvedValue({ diff: '', files: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CompareView', () => {
  it('shows one column per compared run, each naming its model', () => {
    const view = render(<CompareView readOnly={false} />);
    expect(view.getByText('Claude Code · fable')).toBeInTheDocument();
    expect(view.getByText('Claude Code · opus')).toBeInTheDocument();
    expect(view.container.querySelectorAll('.ui-card .compare-open')).toHaveLength(2);
    expect(view.getByText('A run uses a worktree per model.').closest('.ui-card')).toBeInTheDocument();
  });

  it('draws a meter per token count, scaled to the largest among the runs', () => {
    const view = render(<CompareView readOnly={false} />);
    expect(view.getAllByRole('meter')).toHaveLength(8);

    const cacheRead = view.getAllByRole('meter', { name: 'Cache read tokens' });
    expect(cacheRead.map((meter) => meter.getAttribute('aria-valuenow'))).toEqual(['50000', '20000']);
    expect(cacheRead.map((meter) => meter.getAttribute('aria-valuemax'))).toEqual(['50000', '50000']);

    const output = view.getAllByRole('meter', { name: 'Output tokens' });
    expect(output.map((meter) => meter.getAttribute('aria-valuenow'))).toEqual(['200', '900']);
    expect(output.map((meter) => meter.getAttribute('aria-valuemax'))).toEqual(['900', '900']);
  });

  it('marks the chosen file, which starts on the first one', async () => {
    const user = userEvent.setup();
    const view = render(<CompareView readOnly={false} />);
    const engine = view.getByRole('button', { name: /^src\/engine\.ts/ });
    const runs = view.getByRole('button', { name: /^src\/runs\.ts/ });
    expect(engine).toHaveAttribute('aria-pressed', 'true');
    expect(runs).toHaveAttribute('aria-pressed', 'false');

    await user.click(runs);
    expect(runs).toHaveAttribute('aria-pressed', 'true');
    expect(engine).toHaveAttribute('aria-pressed', 'false');
  });

  it('switches between per-run diffs and a distinct pair of results', async () => {
    const user = userEvent.setup();
    const third = makeRun({ id: 'r3', model: 'third', baseCommit: 'd'.repeat(40) });
    setState({ runs: [FABLE, OPUS, third], compareIds: ['r1', 'r2', 'r3'] });
    const view = render(<CompareView readOnly={false} />);
    const each = view.getByRole('radio', { name: 'Each run' });
    expect(each).toHaveAttribute('aria-checked', 'true');
    await user.click(view.getByRole('radio', { name: 'Between two runs' }));
    const from = view.getByRole('combobox', { name: 'From' });
    const to = view.getByRole('combobox', { name: 'To' });
    expect(from).toHaveTextContent('Claude Code · fable');
    expect(to).toHaveTextContent('Claude Code · opus');
    expect(await view.findByText('These two runs left this file the same.')).toBeInTheDocument();
    const options = { path: 'src/engine.ts', scope: 'code', against: 'r1' };
    expect(api.runDiff).toHaveBeenCalledWith('r2', options);
    await user.click(from);
    expect(await view.findByRole('option', { name: /fable/ })).toBeInTheDocument();
    expect(view.queryByRole('option', { name: /opus/ })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(to);
    const thirdOption = await view.findByRole('option', { name: /third/ });
    expect(view.queryByRole('option', { name: /fable/ })).toBeNull();
    await user.click(thirdOption);
    expect(api.runDiff).toHaveBeenCalledWith('r3', options);
    expect(view.getByText(/These runs started from different commits/)).toBeInTheDocument();
    await user.click(view.getAllByRole('button', { name: 'Remove' })[2]);
    expect(to).toHaveTextContent('Claude Code · opus');
    act(() => setState({ compareIds: ['r1', 'r2', 'r3'] }));
    expect(to).toHaveTextContent('Claude Code · opus');
    await user.click(each);
    expect(view.queryByRole('combobox')).toBeNull();
  });

  it('numbers repeated labels by comparison position', async () => {
    const user = userEvent.setup();
    setState({ runs: [FABLE, { ...OPUS, model: FABLE.model }] });
    const view = render(<CompareView readOnly={false} />);
    await user.click(view.getByRole('radio', { name: 'Between two runs' }));
    expect(view.getByRole('combobox', { name: 'From' })).toHaveTextContent('1 · Claude Code · fable');
    expect(view.getByRole('combobox', { name: 'To' })).toHaveTextContent('2 · Claude Code · fable');
  });

  it('shows only the empty message in the direct diff row without files', async () => {
    const user = userEvent.setup();
    setState({ runs: [{ ...FABLE, outcome: null }, { ...OPUS, outcome: null, baseCommit: 'd'.repeat(40) }] });
    const view = render(<CompareView readOnly={false} />);
    await user.click(view.getByRole('radio', { name: 'Between two runs' }));
    expect(view.getByText('No files to show.')).toBeInTheDocument();
    expect(view.queryByRole('combobox')).toBeNull();
    expect(view.queryByText(/These runs started from different commits/)).toBeNull();
    expect(api.runDiff).not.toHaveBeenCalled();
  });

  it('reports a missing result and retries when the result becomes available', async () => {
    const user = userEvent.setup();
    setState({ runs: [{ ...FABLE, outcome: null, baseCommit: null }, OPUS] });
    const view = render(<CompareView readOnly={false} />);
    const message = 'One of these runs has no result to compare.';
    mocked(api.runDiff).mockRejectedValueOnce(new Error(message));
    await user.click(view.getByRole('radio', { name: 'Between two runs' }));
    expect(await view.findByText(message)).toBeInTheDocument();
    expect(view.queryByText(/These runs started from different commits/)).toBeNull();
    act(() => setState({ runs: [FABLE, OPUS] }));
    expect(await view.findByText('These two runs left this file the same.')).toBeInTheDocument();
  });

  it('waits for both results before requesting their diff', async () => {
    const user = userEvent.setup();
    setState({ runs: [FABLE, { ...OPUS, status: 'running' }] });
    const view = render(<CompareView readOnly={false} />);
    mocked(api.runDiff).mockClear();
    await user.click(view.getByRole('radio', { name: 'Between two runs' }));
    expect(view.getByText('Available once both runs have ended.')).toBeInTheDocument();
    expect(api.runDiff).not.toHaveBeenCalled();
  });

  it('returns to the document from the button that leaves Compare', async () => {
    const user = userEvent.setup();
    const view = render(<CompareView readOnly={false} />);
    expect(getState().view).toBe('compare');
    await user.click(view.getByRole('button', { name: 'Document' }));
    expect(getState().view).toBe('document');
  });
});

describe('CompareView endings and checks', () => {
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

  it('says why a failed run failed, and whether each check passed', () => {
    setState({
      runs: [
        { ...FABLE, check: check(true) },
        { ...OPUS, status: 'failed', endReason: 'usage-limit', check: check(false) },
      ],
    });
    const view = render(<CompareView readOnly={false} />);
    expect(view.getByText('· Usage limit')).toBeInTheDocument();
    expect(view.getByText('Check passed')).toBeInTheDocument();
    expect(view.getByText('Check failed')).toBeInTheDocument();
  });
});
