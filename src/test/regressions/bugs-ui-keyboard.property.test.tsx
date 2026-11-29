import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { hashText, type SpecFileData } from '../../core';
import { useKeyboard } from '../../features/shell/useKeyboard';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.setConfig({ testTimeout: 30_000 });

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const FILES = [file('01-a.md', ['# A', 'One.', '## B', 'Two.', '## C', 'Three.'].join('\n\n'))];

const ROLES = ['menu', 'menubar', 'listbox', 'combobox', 'tablist', 'tree', 'radiogroup', 'toolbar', 'dialog', 'alertdialog'] as const;
const SHORTCUTS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k', 'h', 'l', 'r', 'x', '[', ']', 'Escape', 'Enter'] as const;

function Page() {
  useKeyboard(false);
  return (
    <div>
      <p data-testid="text">Some text of the document.</p>
      <button type="button" data-control="button">
        A button
      </button>
      <div role="menu" aria-label="Actions">
        <div role="menuitem" tabIndex={-1} data-control="menu">
          Rename
        </div>
      </div>
      <div role="menubar" aria-label="Menus">
        <div role="menuitem" tabIndex={-1} data-control="menubar">
          File
        </div>
      </div>
      <div role="listbox" aria-label="Options">
        <div role="option" tabIndex={0} data-control="listbox">
          One
        </div>
      </div>
      <button type="button" role="combobox" aria-label="Filter" data-control="combobox">
        All
      </button>
      <div role="tablist" aria-label="Tabs">
        <button type="button" role="tab" data-control="tablist">
          Runs
        </button>
      </div>
      <div role="tree" aria-label="Contents">
        <div role="treeitem" tabIndex={0} data-control="tree">
          Chapter
        </div>
      </div>
      <div role="radiogroup" aria-label="View">
        <button type="button" role="radio" aria-checked="true" data-control="radiogroup">
          Columns
        </button>
      </div>
      <div role="toolbar" aria-label="Format">
        <button type="button" data-control="toolbar">
          Bold
        </button>
      </div>
      <div role="dialog" aria-label="Confirm">
        <button type="button" data-control="dialog">
          Cancel
        </button>
      </div>
      <div role="alertdialog" aria-label="Warning">
        <button type="button" data-control="alertdialog">
          OK
        </button>
      </div>
    </div>
  );
}

function setStore(): void {
  resetState({ phase: 'ready', layout: 'page', view: 'document', marginOpen: false, contentsOpen: true });
  setFiles(FILES);
  setState({ selectedRef: '01-a#b', openRunId: 'run-1', contextHighlight: false, editingRef: null });
}

function snapshot() {
  const state = getState();
  return {
    selectedRef: state.selectedRef,
    view: state.view,
    marginOpen: state.marginOpen,
    contentsOpen: state.contentsOpen,
    contextHighlight: state.contextHighlight,
    editingRef: state.editingRef,
    openRunId: state.openRunId,
    switcherOpen: state.switcherOpen,
  };
}

const control = (role: string) => document.querySelector<HTMLElement>(`[data-control="${role}"]`)!;

beforeEach(() => {
  setStore();
  render(<Page />);
});

afterEach(() => {
  setStore();
});

describe('leave the keys to a control that takes them itself (b7ed610)', () => {
  it('acts on no document shortcut pressed inside a control that keeps its own keys', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ROLES),
        fc.array(fc.constantFrom(...SHORTCUTS), { minLength: 1, maxLength: 4 }),
        (role, keys) => {
          setStore();
          const before = snapshot();
          for (const key of keys) fireEvent.keyDown(control(role), { key });
          expect(snapshot()).toEqual(before);
        }
      ),
      { numRuns: 30 }
    );
  });

  it('acts on no shortcut whose key a control has already used', () => {
    fc.assert(
      fc.property(fc.constantFrom(...SHORTCUTS), (key) => {
        setStore();
        const before = snapshot();
        const text = document.querySelector<HTMLElement>('[data-testid="text"]')!;
        const used = (event: KeyboardEvent) => event.preventDefault();
        text.addEventListener('keydown', used);
        fireEvent.keyDown(text, { key });
        text.removeEventListener('keydown', used);
        expect(snapshot()).toEqual(before);
      }),
      { numRuns: 14 }
    );
  });

  it('still opens the quick switcher from inside any control', () => {
    fc.assert(
      fc.property(fc.constantFrom(...ROLES), (role) => {
        setStore();
        fireEvent.keyDown(control(role), { key: 'k', metaKey: true });
        expect(getState().switcherOpen).toBe(true);
      }),
      { numRuns: 10 }
    );
  });
});
