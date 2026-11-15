import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { RawChapterEditor, SectionEditor } from '../../features/document/SectionEditor';
import { resetState, setFiles } from '../../store/store';

const mocks = vi.hoisted(() => ({
  saveSectionSource: vi.fn(),
  cancelEditing: vi.fn(),
  ensureMarker: vi.fn(),
  saveRawChapter: vi.fn(),
  openRawChapter: vi.fn(),
}));

vi.mock('../../store/actions', () => ({
  saveSectionSource: mocks.saveSectionSource,
  cancelEditing: mocks.cancelEditing,
  ensureMarker: mocks.ensureMarker,
  saveRawChapter: mocks.saveRawChapter,
  openRawChapter: mocks.openRawChapter,
}));

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const REF = '01-engine#runs';
const OPENED = ['## Runs', '', 'A run.'].join('\n');
const TYPED = ['## Runs', '', 'A longer run.'].join('\n');

/** A save that stays under way until the test finishes it. */
function pendingSave(): { resolve: (landed: boolean) => void } {
  let resolve!: (landed: boolean) => void;
  mocks.saveSectionSource.mockReturnValue(
    new Promise<boolean>((done) => {
      resolve = done;
    })
  );
  return { resolve: (landed) => resolve(landed) };
}

function renderSection() {
  const view = render(<SectionEditor sectionRef={REF} chapterKey="01-engine" initial={OPENED} />);
  const textarea = screen.getByLabelText('Section source') as HTMLTextAreaElement;
  return { ...view, textarea };
}

function renderChapter() {
  const view = render(<RawChapterEditor chapterKey="01-engine" initial={OPENED} baseHash="base-hash" />);
  const textarea = screen.getByLabelText('Chapter source') as HTMLTextAreaElement;
  return { ...view, textarea };
}

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-engine.md', ['# Engine <!-- section:id="engine" -->', '', OPENED].join('\n'))]);
  vi.clearAllMocks();
  mocks.saveSectionSource.mockResolvedValue(true);
  mocks.saveRawChapter.mockResolvedValue(true);
});

afterEach(cleanup);

describe('SectionEditor saving', () => {
  it('saves once when Cmd+Enter is pressed twice', () => {
    const { textarea } = renderSection();

    fireEvent.change(textarea, { target: { value: TYPED } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(mocks.saveSectionSource).toHaveBeenCalledTimes(1);
    expect(mocks.saveSectionSource).toHaveBeenCalledWith(REF, OPENED, TYPED);
  });

  it('saves the draft when the editor is left', () => {
    const { textarea, unmount } = renderSection();

    fireEvent.change(textarea, { target: { value: TYPED } });
    unmount();

    expect(mocks.saveSectionSource).toHaveBeenCalledTimes(1);
    expect(mocks.saveSectionSource).toHaveBeenCalledWith(REF, OPENED, TYPED);
  });

  it('saves nothing when the editor is left untouched', () => {
    const { unmount } = renderSection();
    unmount();
    expect(mocks.saveSectionSource).not.toHaveBeenCalled();
  });

  it('saves nothing when the editor is discarded first', () => {
    const { textarea, unmount } = renderSection();

    fireEvent.change(textarea, { target: { value: TYPED } });
    fireEvent.keyDown(textarea, { key: 'Escape' });
    unmount();

    expect(mocks.cancelEditing).toHaveBeenCalledTimes(1);
    expect(mocks.saveSectionSource).not.toHaveBeenCalled();
  });

  it('does not save again when the editor is left after a save that landed', async () => {
    const { textarea, unmount } = renderSection();

    fireEvent.change(textarea, { target: { value: TYPED } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(textarea.readOnly).toBe(true);
    // Leaving the saving state means the write settled; the mock resolves true, so the editor is closed.
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    unmount();

    expect(mocks.saveSectionSource).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft open and editable when the save did not land, and saves it when left', async () => {
    const save = pendingSave();
    const { textarea, unmount } = renderSection();

    fireEvent.change(textarea, { target: { value: TYPED } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(textarea.readOnly).toBe(true);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);

    save.resolve(false);
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    expect(textarea.value).toBe(TYPED);

    unmount();
    expect(mocks.saveSectionSource).toHaveBeenCalledTimes(2);
    expect(mocks.saveSectionSource).toHaveBeenLastCalledWith(REF, OPENED, TYPED);
  });
});

describe('RawChapterEditor saving', () => {
  it('saves once when Cmd+Enter is pressed twice', () => {
    const { textarea } = renderChapter();

    fireEvent.change(textarea, { target: { value: TYPED } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(mocks.saveRawChapter).toHaveBeenCalledTimes(1);
    expect(mocks.saveRawChapter).toHaveBeenCalledWith('01-engine', 'base-hash', TYPED);
  });

  it('does not save the chapter when it is left', () => {
    const { textarea, unmount } = renderChapter();

    fireEvent.change(textarea, { target: { value: TYPED } });
    unmount();

    expect(mocks.saveRawChapter).not.toHaveBeenCalled();
  });
});
