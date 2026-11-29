import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { Run, SpecFileData, hashText } from '../../core';
import { ApiError, api } from '../../api/client';
import { Proposals } from '../../features/margin/Proposals';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      runProposals: vi.fn(),
      decideProposal: vi.fn(),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
    },
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const path = '03-engine.md';

const BASE = [
  '# Engine',
  '',
  'How runs work.',
  '',
  '## Runs <!-- section:id="runs" -->',
  '',
  'A run is one model.',
  'A run keeps a branch.',
  'A run reports when done.',
  'A run starts fast.',
  'It ends cleanly.',
  '',
  '## Agents <!-- section:id="agents" -->',
  '',
  'Command-line tools.',
  '',
  '## Old idea <!-- section:id="old-idea" -->',
  '',
  'To be dropped.',
  '',
].join('\n');

const RUN_EDITS = BASE.replace('A run is one model.', 'Run one.').replace('A run starts fast.', 'Run two.');
const AUTHOR_EDITS = BASE.replace('A run is one model.', 'Mine one.').replace('A run starts fast.', 'Mine two.');

const RUN = { id: '20261114-061502123-k3x9q2', status: 'succeeded', outcome: { headCommit: 'abc' } } as unknown as Run;

function Panel({ readOnly = false }: { readOnly?: boolean }) {
  const run = useApp((s) => s.runs[0]);
  return <Proposals run={run} readOnly={readOnly} />;
}

const card = (root: HTMLElement, key = '03-engine.md#runs') => root.querySelector<HTMLElement>(`[data-proposal="${key}"]`)!;
const titles = (root: HTMLElement) => [...root.querySelectorAll('[data-proposal]')].map((node) => node.getAttribute('data-proposal'));
const phase = (root: HTMLElement, key = '03-engine.md#runs') => card(root, key).getAttribute('data-phase');

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file(path, AUTHOR_EDITS)]);
  setState({ runs: [RUN] });
  vi.mocked(api.runProposals).mockResolvedValue({ files: [{ path, base: BASE, proposed: RUN_EDITS }] });
  vi.mocked(api.writeFile).mockImplementation(async ({ path: target, content }) => ({ file: file(target, content) }));
  vi.mocked(api.deleteFile).mockResolvedValue({ ok: true });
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

describe('a proposal that overlaps the author’s edits', () => {
  it('shows each overlapping part with the author’s text and the run’s, and applies only once every part is chosen', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    expect(card(view.container).querySelectorAll('[data-conflict]')).toHaveLength(2);
    expect(card(view.container).querySelector('[data-conflict="0"] [data-side="mine"]')!.textContent).toContain('Mine one.');
    expect(card(view.container).querySelector('[data-conflict="0"] [data-side="theirs"]')!.textContent).toContain('Run one.');
    expect(phase(view.container)).toBe('reviewing');
    expect(card(view.container).querySelector('[data-choice]')).toBeNull();

    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(phase(view.container)).toBe('choosing'));
    const apply = view.getByText('Apply the choices').closest('button')!;
    expect(apply).toBeDisabled();

    fireEvent.click(card(view.container).querySelector('[data-conflict="0"] [data-choice="mine"]')!);
    expect(apply).toBeDisabled();
    fireEvent.click(card(view.container).querySelector('[data-conflict="1"] [data-choice="both"]')!);
    expect(apply).not.toBeDisabled();

    fireEvent.click(apply);
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    expect(vi.mocked(api.writeFile)).toHaveBeenCalledTimes(1);
    const written = vi.mocked(api.writeFile).mock.calls[0][0].content;
    expect(written).toBe(AUTHOR_EDITS.replace('Mine two.', 'Mine two.\nRun two.'));
    expect(api.decideProposal).toHaveBeenCalledWith(RUN.id, `${path}#runs`, 'accepted');
  });

  it('keeps the author’s text where the author is chosen, and the run’s where the run is chosen', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(phase(view.container)).toBe('choosing'));
    fireEvent.click(card(view.container).querySelector('[data-conflict="0"] [data-choice="mine"]')!);
    fireEvent.click(card(view.container).querySelector('[data-conflict="1"] [data-choice="theirs"]')!);
    fireEvent.click(view.getByText('Apply the choices').closest('button')!);
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    expect(vi.mocked(api.writeFile).mock.calls[0][0].content).toBe(AUTHOR_EDITS.replace('Mine two.', 'Run two.'));
  });

  it('goes back to reading without applying when the author does not want to choose yet', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(phase(view.container)).toBe('choosing'));
    fireEvent.click(view.getByText('Back'));
    await waitFor(() => expect(phase(view.container)).toBe('reviewing'));
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('says nothing was applied when the text changes while the author is choosing', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(phase(view.container)).toBe('choosing'));
    fireEvent.click(card(view.container).querySelector('[data-conflict="0"] [data-choice="mine"]')!);

    act(() => setFiles([file(path, AUTHOR_EDITS.replace('It ends cleanly.', 'It ends, the author adds.'))]));
    await waitFor(() => expect(phase(view.container)).toBe('stale'));
    expect(card(view.container).textContent).toContain('The text changed while you were deciding, so nothing was applied.');
    expect(api.writeFile).not.toHaveBeenCalled();

    fireEvent.click(view.getByText('Look again'));
    await waitFor(() => expect(phase(view.container)).toBe('reviewing'));
    expect(card(view.container).textContent).toContain('It ends, the author adds.');
  });
});

describe('a proposal that does not overlap the author’s edits', () => {
  const CLEAN = AUTHOR_EDITS;

  beforeEach(() => {
    setFiles([file(path, CLEAN)]);
    vi.mocked(api.runProposals).mockResolvedValue({
      files: [{ path, base: BASE, proposed: BASE.replace('It ends cleanly.', 'It ends cleanly, and the run adds a line.') }],
    });
  });

  it('says the author’s edits are kept, previews the merged text and writes it', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    expect(card(view.container).textContent).toContain('You have changed this text since the run started');
    expect(card(view.container).textContent).toContain('Your changes are kept');
    expect(card(view.container).querySelector('[data-conflict]')).toBeNull();
    const after = [...card(view.container).querySelectorAll('ins')].map((node) => node.textContent).join('');
    expect(after).toContain('and the run adds a line');

    fireEvent.click(view.getByText('Accept'));
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    const written = vi.mocked(api.writeFile).mock.calls[0][0].content;
    expect(written).toContain('Mine one.');
    expect(written).toContain('Mine two.');
    expect(written).toContain('It ends cleanly, and the run adds a line.');
  });
});

describe('a removal the author has edited since', () => {
  it('builds the question with the author’s changes in it', async () => {
    const edited = BASE.replace('To be dropped.', 'To be dropped, but the author kept a note.');
    setFiles([file(path, edited)]);
    vi.mocked(api.runProposals).mockResolvedValue({ files: [{ path, base: BASE, proposed: BASE.replace('## Old idea <!-- section:id="old-idea" -->\n\nTo be dropped.\n', '') }] });
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#old-idea`]));
    fireEvent.click(view.getByText('Remove it'));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1));
    expect(vi.mocked(window.confirm).mock.calls[0][0]).toContain('along with the changes you made since the run started');
    await waitFor(() => expect(api.writeFile).toHaveBeenCalledTimes(1));
    const written = vi.mocked(api.writeFile).mock.calls[0][0].content;
    expect(written).not.toContain('old-idea');
    expect(written).toContain('Command-line tools.');
  });
});

describe('a proposal offered in reading mode', () => {
  it('shows the overlapping texts but offers nothing to choose or accept', async () => {
    const view = render(<Panel readOnly />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    expect(card(view.container).querySelectorAll('[data-conflict]')).toHaveLength(2);
    expect(card(view.container).querySelector('[data-choice]')).toBeNull();
    expect(view.queryByText('Accept')).toBeNull();
    expect(view.queryByText('Apply the choices')).toBeNull();
    expect(view.queryByText('Decline')).toBeNull();
  });
});

describe('a conflict between deleting a line and writing a blank one', () => {
  it('names each side’s shape, so two empty texts are not two dashes', async () => {
    setFiles([file(path, BASE.replace('A run is one model.', ''))]);
    vi.mocked(api.runProposals).mockResolvedValue({ files: [{ path, base: BASE, proposed: BASE.replace('A run is one model.\n', '') }] });
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    const part = card(view.container).querySelector('[data-conflict="0"]')!;
    const mine = part.querySelector('[data-side="mine"] pre')!;
    const theirs = part.querySelector('[data-side="theirs"] pre')!;
    expect(mine.getAttribute('data-shape')).toBe('blank');
    expect(mine.textContent).toBe('A blank line');
    expect(theirs.getAttribute('data-shape')).toBe('deleted');
    expect(theirs.textContent).toBe('Deleted');
  });
});

describe('a text change that lands while the choices are being applied', () => {
  it('takes the new text, so a 409 does not leave the card stuck', async () => {
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(phase(view.container)).toBe('choosing'));
    fireEvent.click(card(view.container).querySelector('[data-conflict="0"] [data-choice="mine"]')!);
    fireEvent.click(card(view.container).querySelector('[data-conflict="1"] [data-choice="theirs"]')!);

    vi.mocked(api.writeFile).mockRejectedValueOnce(new ApiError(409, 'conflict', { error: 'conflict', file: file(path, BASE) }));
    fireEvent.click(view.getByText('Apply the choices').closest('button')!);
    await waitFor(() => expect(phase(view.container)).toBe('stale'));
    fireEvent.click(view.getByText('Look again'));
    await waitFor(() => expect(phase(view.container)).toBe('reviewing'));
    expect(card(view.container).querySelectorAll('[data-conflict]')).toHaveLength(0);

    fireEvent.click(card(view.container).querySelector('[data-variant="primary"]')!);
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    expect(vi.mocked(api.writeFile).mock.calls.at(-1)![0].content).toContain('Run one.');
  });
});

describe('declining a proposal', () => {
  it('is a phase of its own while the decision is being saved, and takes the card off the list', async () => {
    let settle: (run: Run) => void = () => {};
    vi.mocked(api.decideProposal).mockImplementationOnce(
      () =>
        new Promise<Run>((resolve) => {
          settle = resolve;
        })
    );
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(view.getByText('Decline'));
    await waitFor(() => expect(phase(view.container)).toBe('declining'));
    expect((view.getByText('Declining…').closest('button') as HTMLButtonElement).disabled).toBe(true);

    act(() => settle({ ...getState().runs[0], proposalDecisions: { [`${path}#runs`]: 'declined' } }));
    await waitFor(() => expect(titles(view.container)).toEqual([]));
    expect(api.decideProposal).toHaveBeenCalledWith(RUN.id, `${path}#runs`, 'declined');
  });
});

describe('a decline that cannot be saved', () => {
  it('stays on the card and asks again instead of showing it as declined', async () => {
    vi.mocked(api.decideProposal).mockRejectedValueOnce(new Error('The decision could not be saved'));
    const view = render(<Panel />);
    await waitFor(() => expect(titles(view.container)).toEqual([`${path}#runs`]));
    fireEvent.click(view.getByText('Decline'));
    await waitFor(() => expect(phase(view.container)).toBe('refused'));
    expect(card(view.container).textContent).not.toContain('Declined.');
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/The decision could not be saved/);

    fireEvent.click(view.getByText('Look again'));
    await waitFor(() => expect(phase(view.container)).toBe('reviewing'));
    fireEvent.click(view.getByText('Decline'));
    await waitFor(() => expect(titles(view.container)).toEqual([]));
  });
});
