import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { Run, SpecFileData, hashText, listProposals } from '../../core';
import { ApiError, api } from '../../api/client';
import { Proposals } from '../../features/margin/Proposals';
import { acceptBranchProposal } from '../../store/actions';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return { ...actual, api: { ...actual.api, runProposals: vi.fn(), decideProposal: vi.fn(), decideBranchProposal: vi.fn(), writeFile: vi.fn(), deleteFile: vi.fn() } };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const BASE = ['# Engine', '', 'How runs work.', '', '## Runs', '', 'A run is one model.', '', '## Agents', '', 'Command-line tools.', '', '## Old idea', '', 'To be dropped.', ''].join('\n');
const THEIRS = BASE.replace('A run is one model.', 'A run is one model implementing one slice.')
  .replace('## Agents\n', '## Limits\n\nAt most three at once.\n\n## Agents\n')
  .replace('## Old idea\n\nTo be dropped.\n', '');
const RUN = { id: '20261114-061502123-k3x9q2', status: 'succeeded', outcome: { headCommit: 'abc' } } as unknown as Run;

/** Reads the run from the store, as the margin does, so a recorded decision shows. */
function Panel({ readOnly = false }: { readOnly?: boolean }) {
  const run = useApp((s) => s.runs[0]);
  return <Proposals run={run} readOnly={readOnly} />;
}

const titles = (root: HTMLElement) => [...root.querySelectorAll('[data-proposal]')].map((card) => card.getAttribute('data-proposal'));

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('03-engine.md', BASE)]);
  setState({ runs: [RUN] });
  vi.mocked(api.runProposals).mockResolvedValue({ files: [{ path: '03-engine.md', base: BASE, proposed: THEIRS }] });
  vi.mocked(api.writeFile).mockImplementation(async ({ path, content }) => ({ file: file(path, content) }));
  vi.mocked(api.decideProposal).mockImplementation(async (_id, key, decision) => {
    const decisions = { ...(getState().runs[0].proposalDecisions ?? {}) };
    if (decision === null) delete decisions[key];
    else decisions[key] = decision;
    return { ...getState().runs[0], proposalDecisions: decisions };
  });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Proposals', () => {
  it('offers each edit on its own and writes only the one that is accepted', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#runs', '03-engine.md#limits', '03-engine.md#old-idea']));
    const card = (key: string) => view.container.querySelector<HTMLElement>(`[data-proposal="${key}"]`)!;
    expect(card('03-engine.md#runs').querySelector('ins')!.textContent).toContain('implementing');

    fireEvent.click(card('03-engine.md#runs').querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#limits', '03-engine.md#old-idea']));
    // Only that section changed in the author's chapter.
    expect(getState().files[0].content).toBe(BASE.replace('A run is one model.', 'A run is one model implementing one slice.'));
    expect(api.writeFile).toHaveBeenCalledWith({ path: '03-engine.md', content: getState().files[0].content, baseHash: hashText(BASE) });
    expect(api.decideProposal).toHaveBeenCalledWith(RUN.id, '03-engine.md#runs', 'accepted');

    // An addition lands where the run had it; a removal asks first.
    fireEvent.click(card('03-engine.md#limits').querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#old-idea']));
    fireEvent.click(view.getByText('Remove it'));
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(getState().files[0].content).toBe(THEIRS);
    expect(view.getByText(/3 proposals accepted/)).toBeTruthy();
  });

  it('declines without touching the text, and lets the author reconsider', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
    fireEvent.click(view.container.querySelector('[data-proposal="03-engine.md#runs"]')!.querySelectorAll('button')[2]);
    await waitFor(() => expect(titles(view.container)).toEqual(['03-engine.md#limits', '03-engine.md#old-idea']));
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().files[0].content).toBe(BASE);

    fireEvent.click(view.getByText('1 proposal declined'));
    fireEvent.click(view.getByText('Reconsider'));
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
  });

  it('does not remove a section whose chapter changed while the question was open', async () => {
    const grown = BASE.replace('To be dropped.', 'To be dropped.\n\n### Kept after all\n\nNot seen yet.');
    vi.mocked(window.confirm).mockImplementation(() => {
      setFiles([file('03-engine.md', grown)]);
      return true;
    });
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
    fireEvent.click(view.getByText('Remove it'));
    await waitFor(() => expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/03-engine\.md changed while the question was open/));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().files[0].content).toBe(grown);
    expect(api.decideProposal).not.toHaveBeenCalled();
  });

  it('does not remove a section the author edited after the question, when the write is retried', async () => {
    const edited = BASE.replace('To be dropped.', 'To be dropped, and then kept by the author.');
    // The first write meets a conflict: the chapter on disk holds the author's new sentence. The retry must not delete it.
    vi.mocked(api.writeFile).mockReset();
    vi.mocked(api.writeFile).mockRejectedValueOnce(new ApiError(409, 'conflict', { error: 'conflict', file: file('03-engine.md', edited) }));
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
    fireEvent.click(view.getByText('Remove it'));
    await waitFor(() => expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/has changed, so it was not applied/));
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(getState().files[0].content).toBe(edited);
    expect(api.decideProposal).not.toHaveBeenCalled();
  });

  it('holds a branch’s removal to the same check, so text written since it was read is kept', async () => {
    const [removal] = listProposals([{ path: '03-engine.md', base: BASE, proposed: THEIRS }], () => BASE).proposals.filter((p) => p.kind === 'remove');
    const edited = BASE.replace('To be dropped.', 'To be dropped, and then kept by the author.');
    setFiles([file('03-engine.md', edited)]);
    expect(await acceptBranchProposal('feature/limits', removal)).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(api.decideBranchProposal).not.toHaveBeenCalled();
    expect(getState().files[0].content).toBe(edited);
  });

  it('compares with the author’s text as it is now, and offers nothing to change in reading mode', async () => {
    setFiles([file('03-engine.md', BASE.replace('A run is one model.', 'A run is one model, in one worktree.'))]);
    const view = render(<Panel readOnly />);
    await waitFor(() => expect(titles(view.container)).toHaveLength(3));
    const card = view.container.querySelector<HTMLElement>('[data-proposal="03-engine.md#runs"]')!;
    expect(card.textContent).toContain('You have changed this text since the run started');
    expect([...card.querySelectorAll('del')].map((d) => d.textContent).join('')).toContain('worktree');
    expect(view.queryByText('Accept')).toBeNull();
    expect(view.queryByText('Decline')).toBeNull();
  });
});
