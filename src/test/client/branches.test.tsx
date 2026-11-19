import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BranchInfo, ProposalDecision, SpecFileData, hashText } from '../../core';
import { api } from '../../api/client';
import { LedgerView } from '../../features/ledger/LedgerView';
import { formatDateTime } from '../../lib/format';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      worktrees: vi.fn(),
      branches: vi.fn(),
      branchProposals: vi.fn(),
      decideBranchProposal: vi.fn(),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
    },
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const BASE = ['# Engine', '', 'How runs work.', '', '## Runs', '', 'A run is one model.', '', '## Agents', '', 'Command-line tools.', '', '## Old idea', '', 'To be dropped.', ''].join('\n');
const THEIRS = BASE.replace('A run is one model.', 'A run is one model implementing one slice.')
  .replace('## Agents\n', '## Limits\n\nAt most three at once.\n\n## Agents\n')
  .replace('## Old idea\n\nTo be dropped.\n', '');

const BRANCH: BranchInfo = {
  name: 'harness/goals',
  tip: 'b'.repeat(40),
  tipAt: '2026-11-18T10:00:00.000Z',
  base: 'a'.repeat(40),
  specFiles: 1,
};

/** The author's decisions, as the server would hold them. */
let decisions: Record<string, ProposalDecision> = {};

/** The proposal cards on screen, by key. */
const titles = (root: HTMLElement) => [...root.querySelectorAll('[data-proposal]')].map((card) => card.getAttribute('data-proposal'));
const card = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`[data-proposal="${key}"]`)!;

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' }, runsAvailable: { available: true, reason: null } });
  setFiles([file('03-engine.md', BASE)]);
  decisions = {};
  vi.mocked(api.worktrees).mockResolvedValue([]);
  vi.mocked(api.branches).mockResolvedValue([BRANCH]);
  vi.mocked(api.branchProposals).mockImplementation(async () => ({
    branch: BRANCH.name,
    base: BRANCH.base,
    tip: BRANCH.tip,
    files: [{ path: '03-engine.md', base: BASE, proposed: THEIRS }],
    decisions: { ...decisions },
  }));
  vi.mocked(api.decideBranchProposal).mockImplementation(async (_branch, key, decision) => {
    if (decision === null) delete decisions[key];
    else decisions[key] = decision;
    return { branch: BRANCH.name, decisions: { ...decisions } };
  });
  vi.mocked(api.writeFile).mockImplementation(async ({ path, content }) => ({ file: file(path, content) }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('branches in the ledger', () => {
  it('lists each branch with its tip and how many proposals are left', async () => {
    const view = render(<LedgerView readOnly={false} />);
    await waitFor(() => expect(view.getByText('harness/goals')).toBeInTheDocument());
    expect(view.getByText('bbbbbbb')).toBeInTheDocument();
    expect(view.getByText(formatDateTime(BRANCH.tipAt))).toBeInTheDocument();
    expect(view.getByText('1 file changed')).toBeInTheDocument();
    expect(view.getByText('3 proposals to decide')).toBeInTheDocument();
  });

  it('opens a branch and shows its proposals as a run’s are shown', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly={false} />);
    await waitFor(() => expect(view.getByText('harness/goals')).toBeInTheDocument());
    await user.click(view.getByRole('button', { name: /harness\/goals/ }));
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#runs', '03-engine.md#limits', '03-engine.md#old-idea']));
    expect(view.getByText(/This branch edits the specification/)).toBeInTheDocument();
  });

  it('keeps the list fresh when the server reports a change to git', async () => {
    render(<LedgerView readOnly={false} />);
    await waitFor(() => expect(api.branches).toHaveBeenCalledTimes(1));
    act(() => setState({ git: { branch: 'main', head: 'c'.repeat(40), dirtySpecFiles: [] } }));
    await waitFor(() => expect(api.branches).toHaveBeenCalledTimes(2));
  });
});

describe('deciding on a branch’s proposals', () => {
  it('writes an accepted proposal into the document and records the decision on the branch', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly={false} />);
    await waitFor(() => expect(view.getByText('harness/goals')).toBeInTheDocument());
    await user.click(view.getByRole('button', { name: /harness\/goals/ }));
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));

    fireEvent.click(card(view.container, '03-engine.md#runs').querySelector('[data-variant="primary"]')!);

    await waitFor(() => expect(api.decideBranchProposal).toHaveBeenCalledWith(BRANCH.name, '03-engine.md#runs', 'accepted'));
    expect(getState().files[0].content).toBe(BASE.replace('A run is one model.', 'A run is one model implementing one slice.'));
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#limits', '03-engine.md#old-idea']));
  });

  it('declines without touching the text, and leaves fewer proposals to decide', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly={false} />);
    await waitFor(() => expect(view.getByText('harness/goals')).toBeInTheDocument());
    await user.click(view.getByRole('button', { name: /harness\/goals/ }));
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));

    fireEvent.click(card(view.container, '03-engine.md#runs').querySelectorAll('button')[2]);

    await waitFor(() => expect(api.decideBranchProposal).toHaveBeenCalledWith(BRANCH.name, '03-engine.md#runs', 'declined'));
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().files[0].content).toBe(BASE);
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#limits', '03-engine.md#old-idea']));
    expect(view.getByText('1 proposal declined')).toBeInTheDocument();
    await waitFor(() => expect(view.getByText('2 proposals to decide')).toBeInTheDocument());
  });

  it('offers nothing to decide in reading mode', async () => {
    const user = userEvent.setup();
    const view = render(<LedgerView readOnly />);
    await waitFor(() => expect(view.getByText('harness/goals')).toBeInTheDocument());
    await user.click(view.getByRole('button', { name: /harness\/goals/ }));
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
    expect(view.queryByText('Accept')).toBeNull();
    expect(view.queryByText('Decline')).toBeNull();
  });
});
