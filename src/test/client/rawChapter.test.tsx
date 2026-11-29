import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SpecFileData, WriteFileRequest } from '../../core';
import { hashText } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), deleteFile: vi.fn(async () => ({})) } };
});

import { ApiError, api } from '../../api/client';
import { DocumentView } from '../../features/document/DocumentView';
import { deleteChapter, openRawChapter, select, setLayout, setView, settleEditing, startEditing } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ENGINE = ['# Engine <!-- section:id="engine" -->', '', 'Intro.', '', '## Runs <!-- section:id="runs" -->', '', 'A run.'].join('\n');
const TYPED = ENGINE.replace('A run.', 'A longer run.');
const OUTSIDE = `${ENGINE}\n\n## Written elsewhere\n\nBy another program.`;

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const written = () => mocked(api.writeFile).mock.calls.map(([body]) => body as WriteFileRequest);
const source = () => screen.getByLabelText('Chapter source') as HTMLTextAreaElement;
const session = () => getState().editSession;

function openRaw() {
  const view = render(<DocumentView readOnly={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit this chapter as raw text' }));
  return view;
}

function typeRaw() {
  const view = openRaw();
  fireEvent.change(source(), { target: { value: TYPED } });
  return view;
}

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'page', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-engine.md', ENGINE)]);
  mocked(api.writeFile).mockReset();
  mocked(api.writeFile).mockImplementation(async (body) => ({
    file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
  }));
});

afterEach(() => {
  session()?.actor.send({ type: 'CLOSE' });
  cleanup();
});

describe('a chapter as raw text', () => {
  it('opens the whole file in an editing session of its own', () => {
    openRaw();
    expect(source().value).toBe(ENGINE);
    expect(getState()).toMatchObject({ rawChapterKey: '01-engine', editingRef: null, editSession: { what: 'chapter' } });
  });

  it('saves once when Cmd+Enter is pressed twice', async () => {
    typeRaw();
    fireEvent.keyDown(source(), { key: 'Enter', metaKey: true });
    fireEvent.keyDown(source(), { key: 'Enter', metaKey: true });
    await settle();

    expect(written()).toHaveLength(1);
    expect(written()[0]).toMatchObject({ path: '01-engine.md', content: TYPED, baseHash: hashText(ENGINE) });
    expect(getState()).toMatchObject({ rawChapterKey: null, editSession: null });
  });

  it('closes on Escape when nothing was changed', () => {
    openRaw();
    fireEvent.keyDown(source(), { key: 'Escape' });
    expect(getState()).toMatchObject({ rawChapterKey: null, editSession: null });
  });

  it('asks once before Escape discards changed text, and keeps it when the author writes on', () => {
    typeRaw();
    fireEvent.keyDown(source(), { key: 'Escape' });

    expect(screen.getByText('Discard what you wrote?')).toBeInTheDocument();
    expect(source().value).toBe(TYPED);

    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }));
    expect(screen.queryByText('Discard what you wrote?')).not.toBeInTheDocument();
    expect(source().value).toBe(TYPED);

    fireEvent.keyDown(source(), { key: 'Escape' });
    fireEvent.keyDown(source(), { key: 'Escape' });
    expect(getState()).toMatchObject({ rawChapterKey: null, editSession: null });
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('never writes over a change made on disk while it was open, and says why', async () => {
    typeRaw();
    act(() => setFiles([file('01-engine.md', OUTSIDE)]));
    expect(screen.getByRole('status')).toHaveTextContent('This file has changed on disk since you opened it');

    mocked(api.writeFile).mockRejectedValueOnce(new ApiError(409, 'Changed on disk', { file: file('01-engine.md', OUTSIDE) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save chapter' }));
    await settle();

    expect(getState().files[0].content).toBe(OUTSIDE);
    expect(written().every((body) => body.baseHash === hashText(ENGINE))).toBe(true);
    expect(source().value).toBe(TYPED);
    expect(screen.getByText(/Not saved\. This chapter changed on disk while you were editing/)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('keeps its text while a section elsewhere is selected', () => {
    typeRaw();
    act(() => select('01-engine#runs'));
    expect(source().value).toBe(TYPED);
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it.each([
    ['the columns', () => setLayout('columns'), { layout: 'columns' }],
    ['a comparison', () => setView('compare'), { view: 'compare' }],
    ['a section’s editor', () => startEditing('01-engine#runs'), { editingRef: '01-engine#runs' }],
  ] as const)('saves before %s takes its place', async (_name, leave, landed) => {
    typeRaw();
    act(() => leave());
    await settle();

    expect(written()[0].content).toBe(TYPED);
    expect(getState()).toMatchObject({ rawChapterKey: null, ...landed });
  });

  it('stays open with its text when the save that leaving asked for is refused', async () => {
    typeRaw();
    mocked(api.writeFile).mockRejectedValue(new ApiError(500, 'The disk is full', null));
    act(() => setView('compare'));
    await settle();

    expect(getState()).toMatchObject({ view: 'document', rawChapterKey: '01-engine' });
    expect(source().value).toBe(TYPED);
    expect(screen.getByText(/Not saved\./)).toBeInTheDocument();
  });

  it('saves and closes when its own button is pressed again', async () => {
    typeRaw();
    fireEvent.click(screen.getByRole('button', { name: 'Edit this chapter as raw text' }));
    await settle();

    expect(written()[0].content).toBe(TYPED);
    expect(getState()).toMatchObject({ rawChapterKey: null, editSession: null });
  });

  it('is saved before reading mode is turned on, and is not drawn in reading mode', async () => {
    const view = typeRaw();
    let closed = false;
    await act(async () => {
      closed = await settleEditing();
    });
    expect(closed).toBe(true);
    expect(written()[0].content).toBe(TYPED);

    act(() => openRawChapter('01-engine'));
    view.rerender(<DocumentView readOnly />);
    expect(screen.queryByLabelText('Chapter source')).not.toBeInTheDocument();
  });

  it('closes with a notice when its file is removed from the folder', async () => {
    typeRaw();
    await act(async () => {
      await deleteChapter('01-engine');
    });

    expect(getState()).toMatchObject({ rawChapterKey: null, editSession: null });
    expect(getState().notices.map((notice) => notice.text)).toContain('The chapter you were editing is no longer in the folder, so what you typed was not saved.');
  });
});
