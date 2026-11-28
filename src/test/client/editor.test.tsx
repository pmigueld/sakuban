import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { RawChapterEditor } from '../../features/document/RawChapterEditor';
import { resetState, setFiles } from '../../store/store';

const mocks = vi.hoisted(() => ({
  saveRawChapter: vi.fn(),
  openRawChapter: vi.fn(),
}));

vi.mock('../../store/actions', () => ({
  saveRawChapter: mocks.saveRawChapter,
  openRawChapter: mocks.openRawChapter,
}));

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const OPENED = ['## Runs', '', 'A run.'].join('\n');
const TYPED = ['## Runs', '', 'A longer run.'].join('\n');

function renderChapter() {
  const view = render(<RawChapterEditor chapterKey="01-engine" initial={OPENED} baseHash="base-hash" />);
  const textarea = screen.getByLabelText('Chapter source') as HTMLTextAreaElement;
  return { ...view, textarea };
}

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-engine.md', ['# Engine <!-- section:id="engine" -->', '', OPENED].join('\n'))]);
  vi.clearAllMocks();
  mocks.saveRawChapter.mockResolvedValue(true);
});

afterEach(cleanup);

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
