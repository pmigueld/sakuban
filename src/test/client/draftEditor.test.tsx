import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createActor, fromPromise } from 'xstate';
import { NEW_SECTION_TITLE, SpecFileData, hashText } from '../../core';
import { DraftEditor, type DraftPlace } from '../../features/document/DraftEditor';
import type { SectionDraft } from '../../lib/sectionDraft';
import { SaveOutcome, editSessionMachine } from '../../store/editSessionMachine';
import { resetState, setFiles } from '../../store/store';

const mocks = vi.hoisted(() => ({ ensureMarker: vi.fn() }));

vi.mock('../../store/actions', () => ({ ensureMarker: mocks.ensureMarker }));

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const OPENED: SectionDraft = { title: 'Runs', body: 'A run.' };

interface Options {
  place?: DraftPlace;
  save?: (draft: SectionDraft) => Promise<SaveOutcome>;
  chapterKey?: string | null;
  closable?: boolean;
}

function open(opened: SectionDraft = OPENED, options: Options = {}) {
  const save = vi.fn(options.save ?? (async (): Promise<SaveOutcome> => ({ saved: true })));
  const ended = vi.fn();
  const actor = createActor(
    editSessionMachine.provide({
      actors: { save: fromPromise<SaveOutcome, SectionDraft>(({ input }) => save(input)) },
      actions: { ended },
    }),
    { input: opened }
  ).start();
  const view = render(
    <DraftEditor
      actor={actor}
      place={options.place ?? 'card'}
      level={2}
      chapterKey={options.chapterKey === undefined ? '01-engine' : options.chapterKey}
      closable={options.closable}
    />
  );
  const title = screen.getByLabelText('Title') as HTMLTextAreaElement;
  const body = screen.getByLabelText('Text') as HTMLTextAreaElement;
  return { ...view, actor, save, ended, title, body };
}

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([
    file('01-engine.md', ['# Engine <!-- section:id="engine" -->', '', '## Runs', '', 'A run.', '', '## Worktrees', '', 'A place.'].join('\n')),
    file('02-ui.md', ['# Interface', '', 'The page.'].join('\n')),
  ]);
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('DraftEditor fields', () => {
  it('shows the title and the body apart, with the level the tree gives', () => {
    const { title, body } = open();
    expect(title.value).toBe('Runs');
    expect(body.value).toBe('A run.');
    expect(screen.getByText('H2')).toBeInTheDocument();
  });

  it('puts the caret at the end of the body of a section that has a title', () => {
    const { body } = open();
    expect(document.activeElement).toBe(body);
    expect(body.selectionStart).toBe('A run.'.length);
  });

  it('selects the placeholder title of a new section so typing replaces it', () => {
    const { title } = open({ title: NEW_SECTION_TITLE, body: '' });
    expect(document.activeElement).toBe(title);
    expect(title.selectionStart).toBe(0);
    expect(title.selectionEnd).toBe(NEW_SECTION_TITLE.length);
  });

  it('starts in the title when there is none yet', () => {
    const { title } = open({ title: '', body: '' });
    expect(document.activeElement).toBe(title);
  });

  it('takes the type of the place it is in', () => {
    const card = open(OPENED, { place: 'card' });
    expect(card.title.className).toContain('gcard-title');
    expect(card.body.className).toContain('prose-card');
    cleanup();
    const page = open(OPENED, { place: 'page' });
    expect(page.title.className).toContain('sec-title h2');
    expect(page.body.className).not.toContain('prose-card');
  });

  it('moves from the title to the body on Enter, and never puts a line break in the title', () => {
    const { title, body, actor } = open();
    title.focus();
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(document.activeElement).toBe(body);

    fireEvent.change(title, { target: { value: 'Runs\nand branches' } });
    expect(actor.getSnapshot().context.title).toBe('Runs and branches');
  });

  it('goes back to the title with the up arrow at the very start of the body', () => {
    const { title, body } = open();
    body.setSelectionRange(0, 0);
    fireEvent.keyDown(body, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(title);
  });
});

describe('DraftEditor saving and leaving', () => {
  it('saves the title and the body with Cmd+Enter from either field', async () => {
    const { title, body, save, ended } = open();
    fireEvent.change(body, { target: { value: 'A longer run.' } });
    fireEvent.change(title, { target: { value: 'Runs and branches' } });
    fireEvent.keyDown(title, { key: 'Enter', metaKey: true });

    expect(save).toHaveBeenCalledWith({ title: 'Runs and branches', body: 'A longer run.' });
    await waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
  });

  it('locks the fields while the save is on its way', () => {
    const { body, title } = open(OPENED, { save: () => new Promise<SaveOutcome>(() => {}) });
    fireEvent.change(body, { target: { value: 'A longer run.' } });
    fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true });

    expect(body.readOnly).toBe(true);
    expect(title.readOnly).toBe(true);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the text and says it was not saved when the save is refused', async () => {
    const { body, ended } = open(OPENED, { save: async () => ({ saved: false, reason: 'This section changed on disk while you were editing.' }) });
    fireEvent.change(body, { target: { value: 'Refused text.' } });
    fireEvent.keyDown(body, { key: 'Enter', metaKey: true });

    expect(await screen.findByText('Not saved. Your text is still here. This section changed on disk while you were editing.')).toBeInTheDocument();
    expect(body.value).toBe('Refused text.');
    expect(body.readOnly).toBe(false);
    expect(ended).not.toHaveBeenCalled();
  });

  it('asks for a title instead of saving without one', () => {
    const { title, save } = open();
    fireEvent.change(title, { target: { value: '' } });
    fireEvent.keyDown(title, { key: 'Enter', metaKey: true });

    expect(screen.getByText('Give it a title first.')).toBeInTheDocument();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(title);
    expect(save).not.toHaveBeenCalled();
  });

  it('closes on Escape when nothing was typed', () => {
    const { body, ended, save } = open();
    fireEvent.keyDown(body, { key: 'Escape' });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('asks once before Escape discards what was typed, and discards on the second Escape', () => {
    const { body, ended } = open();
    fireEvent.change(body, { target: { value: 'An hour of writing.' } });
    fireEvent.keyDown(body, { key: 'Escape' });

    expect(screen.getByText('Discard what you wrote?')).toBeInTheDocument();
    expect(body.value).toBe('An hour of writing.');
    expect(ended).not.toHaveBeenCalled();

    fireEvent.keyDown(body, { key: 'Escape' });
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('goes on writing when the author keeps the text', () => {
    const { body, ended } = open();
    fireEvent.change(body, { target: { value: 'Kept.' } });
    fireEvent.keyDown(body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }));

    expect(screen.queryByText('Discard what you wrote?')).toBeNull();
    expect(document.activeElement).toBe(body);
    expect(body.value).toBe('Kept.');
    expect(ended).not.toHaveBeenCalled();
  });

  it('asks before the Discard button drops what was typed', () => {
    const { body, ended } = open();
    fireEvent.change(body, { target: { value: 'Typed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByText('Discard what you wrote?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('puts the caret back in the text when the question replaces the button that was pressed', () => {
    const { title, ended } = open();
    fireEvent.change(title, { target: { value: 'Runs, renamed' } });
    title.focus();
    const discard = screen.getByRole('button', { name: 'Discard' });
    discard.focus();
    fireEvent.click(discard);

    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('returns to the field the author was in when they keep the text', () => {
    const { title } = open();
    fireEvent.change(title, { target: { value: 'Runs, renamed' } });
    title.focus();
    fireEvent.keyDown(title, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }));
    expect(document.activeElement).toBe(title);
  });

  it('takes Escape and Cmd+Enter from its buttons as well as its fields', () => {
    const { body, save } = open();
    fireEvent.change(body, { target: { value: 'Typed.' } });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Save' }), { key: 'Escape' });
    expect(screen.getByText('Discard what you wrote?')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Keep writing' }), { key: 'Enter', metaKey: true });
    expect(save).toHaveBeenCalledWith({ title: 'Runs', body: 'Typed.' });
  });
});

describe('DraftEditor that cannot be closed empty', () => {
  it('offers no way to discard while nothing is written, and ignores Escape', () => {
    const { title, ended } = open({ title: '', body: '' }, { closable: false, chapterKey: null });
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(ended).not.toHaveBeenCalled();
  });

  it('asks before discarding once something is written', () => {
    const { title, ended } = open({ title: '', body: '' }, { closable: false, chapterKey: null });
    fireEvent.change(title, { target: { value: 'Bookmark shelf' } });
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(screen.getByText('Discard what you wrote?')).toBeInTheDocument();
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe('DraftEditor links', () => {
  it('offers sections after [[ and writes the chosen link into the body', () => {
    const { body, actor } = open();
    fireEvent.change(body, { target: { value: 'See [[work', selectionStart: 10 } });

    const option = screen.getByRole('option', { name: /Worktrees/ });
    fireEvent.mouseDown(option);

    expect(actor.getSnapshot().context.body).toBe('See [[#worktrees|Worktrees]]');
    expect(mocks.ensureMarker).toHaveBeenCalledWith('01-engine#worktrees');
  });

  it('closes the list on Escape without asking about the text', () => {
    const { body } = open();
    fireEvent.change(body, { target: { value: 'See [[work', selectionStart: 10 } });
    fireEvent.keyDown(body, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByText('Discard what you wrote?')).toBeNull();
  });

  it('offers no links where there are no sections to link to yet', () => {
    const { body } = open({ title: '', body: '' }, { chapterKey: null });
    fireEvent.change(body, { target: { value: 'See [[', selectionStart: 6 } });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
