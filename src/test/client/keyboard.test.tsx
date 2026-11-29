import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { useKeyboard } from '../../features/shell/useKeyboard';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../store/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../store/actions')>();
  return { ...original, undo: vi.fn(() => Promise.resolve(false)), redo: vi.fn(() => Promise.resolve(false)) };
});
import { redo, undo } from '../../store/actions';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const FILES = [file('01-a.md', ['# A', 'One.', '## B', 'Two.', '## C', 'Three.'].join('\n\n'))];

function Page() {
  useKeyboard(false);
  return (
    <div>
      <p data-testid="text">Some text of the document.</p>
      <button type="button">A button</button>
      <div role="tablist" aria-label="Tabs">
        <button type="button" role="tab">
          Runs
        </button>
      </div>
      <div role="menu" aria-label="Actions">
        <div role="menuitem" tabIndex={-1}>
          Rename
        </div>
      </div>
      <div role="tree" aria-label="Contents">
        <div role="treeitem" tabIndex={0}>
          Chapter
        </div>
      </div>
      <div role="radiogroup" aria-label="View">
        <button type="button" role="radio" aria-checked="true">
          Columns
        </button>
      </div>
      <button type="button" role="combobox" aria-label="Filter">
        All
      </button>
      <div role="dialog" aria-label="Confirm">
        <button type="button">Cancel</button>
      </div>
      <div className="draft">
        <button type="button">Save the draft</button>
      </div>
    </div>
  );
}

describe('document shortcuts', () => {
  beforeEach(() => {
    resetState({ phase: 'ready', layout: 'page', view: 'document', marginOpen: false, contentsOpen: true });
    setFiles(FILES);
    setState({ selectedRef: '01-a#b' });
    render(<Page />);
  });
  afterEach(cleanup);

  it('move the selection when a key is pressed on the document', () => {
    fireEvent.keyDown(screen.getByTestId('text'), { key: 'ArrowDown' });
    expect(getState().selectedRef).toBe('01-a#c');
    fireEvent.keyDown(screen.getByRole('button', { name: 'A button' }), { key: 'k' });
    expect(getState().selectedRef).toBe('01-a#b');
  });

  it.each([
    ['a tab', () => screen.getByRole('tab', { name: 'Runs' })],
    ['a menu item', () => screen.getByRole('menuitem', { name: 'Rename' })],
    ['a row of a tree', () => screen.getByRole('treeitem', { name: 'Chapter' })],
    ['a segment', () => screen.getByRole('radio', { name: 'Columns' })],
    ['the trigger of a select', () => screen.getByRole('combobox', { name: 'Filter' })],
    ['a button in a dialog', () => screen.getByRole('button', { name: 'Cancel' })],
    ['a button of the open editor', () => screen.getByRole('button', { name: 'Save the draft' })],
  ])('leave the keys to %s', (_name, target) => {
    setState({ openRunId: 'run-1' });
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k', 'h', 'l', 'r', 'x', '[', ']', 'Escape', 'Enter']) {
      fireEvent.keyDown(target(), { key });
    }
    expect(getState()).toMatchObject({
      selectedRef: '01-a#b',
      marginOpen: false,
      contentsOpen: true,
      contextHighlight: false,
      editingRef: null,
      openRunId: 'run-1',
    });
  });

  it('leave alone a key that a control has already used', () => {
    const text = screen.getByTestId('text');
    text.addEventListener('keydown', (event) => event.preventDefault());
    fireEvent.keyDown(text, { key: 'ArrowDown' });
    expect(getState().selectedRef).toBe('01-a#b');
  });

  it('still open the quick switcher from inside a control', () => {
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Rename' }), { key: 'k', metaKey: true });
    expect(getState().switcherOpen).toBe(true);
  });
});

function Shortcuts({ readOnly = false }: { readOnly?: boolean }) {
  useKeyboard(readOnly);
  return (
    <div>
      <p data-testid="text">Some text of the document.</p>
      <textarea aria-label="Draft" />
      <div role="menu" aria-label="Actions">
        <div role="menuitem" tabIndex={-1}>
          Rename
        </div>
      </div>
    </div>
  );
}

describe('undo and redo shortcuts', () => {
  beforeEach(() => {
    resetState({ phase: 'ready', layout: 'page', view: 'document', marginOpen: false, contentsOpen: true });
    setFiles(FILES);
    setState({ selectedRef: '01-a#b' });
    mocked(undo).mockClear();
    mocked(redo).mockClear();
  });
  afterEach(cleanup);

  it.each([
    ['Cmd+Z', { key: 'z', metaKey: true }, 'undo'],
    ['Ctrl+Z', { key: 'z', ctrlKey: true }, 'undo'],
    ['Cmd+Shift+Z', { key: 'Z', metaKey: true, shiftKey: true }, 'redo'],
    ['Ctrl+Shift+Z', { key: 'Z', ctrlKey: true, shiftKey: true }, 'redo'],
    ['Ctrl+Y', { key: 'y', ctrlKey: true }, 'redo'],
  ])('%s asks for %s', (_name, init, which) => {
    render(<Shortcuts />);
    fireEvent.keyDown(screen.getByTestId('text'), init);
    expect(mocked(undo).mock.calls.length).toBe(which === 'undo' ? 1 : 0);
    expect(mocked(redo).mock.calls.length).toBe(which === 'redo' ? 1 : 0);
  });

  it.each([
    ['a text field', () => screen.getByRole('textbox', { name: 'Draft' })],
    ['an open menu', () => screen.getByRole('menuitem', { name: 'Rename' })],
  ])('leave the keys to %s', (_name, target) => {
    render(<Shortcuts />);
    for (const init of [{ key: 'z', metaKey: true }, { key: 'Z', metaKey: true, shiftKey: true }, { key: 'y', ctrlKey: true }]) {
      fireEvent.keyDown(target(), init);
    }
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });

  it('leave the keys alone in read-only mode', () => {
    render(<Shortcuts readOnly />);
    for (const init of [{ key: 'z', metaKey: true }, { key: 'Z', metaKey: true, shiftKey: true }, { key: 'y', ctrlKey: true }]) {
      fireEvent.keyDown(screen.getByTestId('text'), init);
    }
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });
});
