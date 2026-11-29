import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { Profiler } from 'react';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IncomingEntry, SpecFileData, hashText } from '../../core';
import { api } from '../../api/client';
import { ChapterIncoming, IncomingNewChapters, IncomingSection, SectionIncomingBadge } from '../../features/incoming/Incoming';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { ...actual.api, incoming: vi.fn(), decideIncoming: vi.fn(), writeFile: vi.fn(), deleteFile: vi.fn() },
  };
});

const INTRO = [
  '---',
  'title: Introduction',
  '---',
  '',
  '# Intro <!-- section:id="intro" -->',
  '',
  'The product in one line.',
  '',
  '## Goals <!-- section:id="goals" -->',
  '',
  'Build a feature.',
  '',
].join('\n');
const CHANGED = INTRO.replace('Build a feature.', 'Build two features.');
const WIDE = INTRO.replace('title: Introduction', 'title: Intro');
const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ENTRY: IncomingEntry = {
  id: 'mx1jzqle-be2eb9857f28',
  path: '01-intro.md',
  base: INTRO,
  proposed: CHANGED,
  who: 'agent-x',
  when: new Date(Date.now() - 120_000).toISOString(),
};

function open(entries: IncomingEntry[], decisions: Record<string, Record<string, 'accepted' | 'declined'>> = {}): void {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-intro.md', INTRO)]);
  setState({ incoming: entries, incomingDecisions: decisions });
  mocked(api.writeFile).mockImplementation(async ({ path, content }) => ({ file: file(path, content) }));
  mocked(api.decideIncoming).mockImplementation(async (id, key, decision) => ({
    entries: [],
    decisions: decision === null ? {} : { [id]: { [key]: decision } },
  }));
}

beforeEach(() => {
  mocked(api.writeFile).mockReset();
  mocked(api.decideIncoming).mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('incoming changes beside a section', () => {
  it('shows a badge that selects the section and opens its Runs tab', async () => {
    const user = userEvent.setup();
    open([ENTRY]);
    const view = render(<SectionIncomingBadge sectionRef="01-intro#goals" place="page" />);
    await user.click(view.getByRole('button'));
    expect(getState().selectedRef).toBe('01-intro#goals');
    expect(getState().marginOpen).toBe(true);
    expect(getState().marginTab).toBe('runs');
  });

  it('leaves a badge alone when a chapter changes without changing its count', () => {
    open([ENTRY]);
    let renders = 0;
    render(
      <Profiler id="badge" onRender={() => renders++}>
        <SectionIncomingBadge sectionRef="01-intro#intro" place="page" />
        <SectionIncomingBadge sectionRef="01-intro#goals" place="page" />
      </Profiler>
    );
    const before = renders;
    act(() => setFiles([file('01-intro.md', INTRO.replace('The product in one line.', 'The product, in one line.'))]));
    expect(renders).toBe(before);
  });

  it('shows nothing for a section with no changes waiting', () => {
    open([]);
    const view = render(<SectionIncomingBadge sectionRef="01-intro#goals" place="page" />);
    expect(view.container.innerHTML).toBe('');
  });

  it('lists the change with who queued it, and accepting writes the author’s text with the queued base', async () => {
    const user = userEvent.setup();
    open([ENTRY]);
    const view = render(<IncomingSection sectionRef="01-intro#goals" readOnly={false} />);
    await waitFor(() => expect(view.container.querySelectorAll('[data-proposal]')).toHaveLength(1));
    expect(view.container.textContent).toContain('From agent-x');
    expect(view.container.querySelector('[data-proposal="01-intro.md#goals"]')?.textContent).toContain('two');

    await user.click(view.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.decideIncoming).toHaveBeenCalledWith(ENTRY.id, '01-intro.md#goals', 'accepted'));
    expect(api.writeFile).toHaveBeenCalledWith({ path: '01-intro.md', content: CHANGED, baseHash: hashText(INTRO) });
    expect(getState().files[0].content).toBe(CHANGED);
  });

  it('speaks of the queued change, not of who queued it, when merging around the author’s edits', async () => {
    const user = userEvent.setup();
    const mine = INTRO.replace('Build a feature.', 'Build a feature.\n\nThen ship it.');
    open([ENTRY]);
    setFiles([file('01-intro.md', mine)]);
    const view = render(<IncomingSection sectionRef="01-intro#goals" readOnly={false} />);
    await waitFor(() => expect(view.container.querySelectorAll('[data-proposal]')).toHaveLength(1));
    const card = view.container.querySelector('[data-proposal="01-intro.md#goals"]')!;
    expect(card.textContent).toContain('the change’s are merged around them');
    expect(card.textContent).not.toContain('agent-x’s');

    await user.click(view.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.decideIncoming).toHaveBeenCalledWith(ENTRY.id, '01-intro.md#goals', 'accepted'));
    expect(getState().files[0].content).toBe(CHANGED.replace('Build two features.', 'Build two features.\n\nThen ship it.'));
  });

  it('shows the change without actions in reading mode', async () => {
    open([ENTRY]);
    const view = render(<IncomingSection sectionRef="01-intro#goals" readOnly />);
    await waitFor(() => expect(view.container.querySelectorAll('[data-proposal]')).toHaveLength(1));
    expect(view.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Decline' })).toBeNull();
  });
});

describe('incoming changes to a whole chapter', () => {
  it('shows the chapter-wide change on the chapter, and keeps the author’s text when declined', async () => {
    const user = userEvent.setup();
    const wide: IncomingEntry = { ...ENTRY, id: 'wide-entry', proposed: WIDE };
    open([wide]);
    const view = render(<ChapterIncoming path="01-intro.md" readOnly={false} />);
    const badge = view.getByRole('button', { name: /1 chapter-wide change/ });
    expect(badge.textContent).toContain('chapter-wide');
    await user.click(badge);
    const panel = await view.findByRole('dialog', { name: /chapter-wide change/ });
    expect(panel.textContent).toContain('From agent-x');
    await user.click(view.getByRole('button', { name: 'Keep my chapter as it is' }));
    await waitFor(() => expect(api.decideIncoming).toHaveBeenCalledWith('wide-entry', 'beyond', 'declined'));
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('shows a chapter a program queued that is not in the folder yet, and adds it when accepted', async () => {
    const user = userEvent.setup();
    const created: IncomingEntry = { id: 'new-entry', path: '03-new.md', base: null, proposed: '# New\n\nMade by a program.\n', who: 'agent-y', when: ENTRY.when };
    open([created]);
    const view = render(<IncomingNewChapters readOnly={false} place="page" />);
    const block = view.container.querySelector('[data-incoming-chapter="03-new.md"]');
    expect(block).not.toBeNull();
    expect(block!.textContent).toContain('not in your folder yet');
    await user.click(view.getByRole('button', { name: /1 chapter-wide change/ }));
    const panel = await view.findByRole('dialog', { name: /chapter-wide change/ });
    await user.click(await within(panel).findByRole('button', { name: 'Add the chapter' }));
    await waitFor(() => expect(api.writeFile).toHaveBeenCalledWith({ path: '03-new.md', content: created.proposed, baseHash: null }));
    await waitFor(() => expect(api.decideIncoming).toHaveBeenCalledWith('new-entry', '03-new.md', 'accepted'));
  });
});

describe('a queued decline that cannot be saved', () => {
  it('stays on the card and asks again instead of showing it as declined', async () => {
    const user = userEvent.setup();
    open([ENTRY]);
    mocked(api.decideIncoming).mockRejectedValueOnce(new Error('The decision could not be saved'));
    const view = render(<IncomingSection sectionRef="01-intro#goals" readOnly={false} />);
    await waitFor(() => expect(view.container.querySelectorAll('[data-proposal]')).toHaveLength(1));
    await user.click(view.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(view.container.querySelector('[data-proposal]')!.getAttribute('data-phase')).toBe('refused'));
    expect(view.container.textContent).not.toContain('Declined.');
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/The decision could not be saved/);
  });
});
