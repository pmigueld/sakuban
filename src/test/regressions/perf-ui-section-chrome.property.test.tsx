import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { act, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { hashText, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { DocumentView } from '../../features/document/DocumentView';
import { sectionMenu } from '../../features/document/SectionBlock';
import { sectionActionsMenu } from '../../features/document/sectionActions';
import { ShortcutSheet } from '../../features/shell/ShortcutSheet';
import { TopBar } from '../../features/shell/TopBar';
import { useKeyboard } from '../../features/shell/useKeyboard';
import { SHORTCUTS, shortcutKeys, type KeyCombo, type Shortcut } from '../../features/shell/shortcuts';
import * as actions from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../store/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../store/actions')>();
  return {
    ...original,
    addSection: vi.fn(async () => undefined),
    addSectionAbove: vi.fn(async () => undefined),
    reorderSection: vi.fn(async () => undefined),
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const CONTENT = ['# One', '', '## A', '', 'A words.', '', '### A one', '', 'A one words.', '', '## B', '', 'B words.', '', '## C', '', 'C words.'].join('\n');

const SECTIONS = ['01-keys#one', '01-keys#a', '01-keys#a-one', '01-keys#b', '01-keys#c'];

type Layout = 'page' | 'columns';

function load(layout: Layout, readOnly = false): void {
  resetState({ phase: 'ready', view: 'document', layout, contentsOpen: false, marginOpen: false });
  setFiles([file('01-keys.md', CONTENT)]);
  if (readOnly) setState({ openRunId: null });
}

function View({ layout, readOnly }: { layout: Layout; readOnly: boolean }) {
  return layout === 'columns' ? <ColumnsView readOnly={readOnly} /> : <DocumentView readOnly={readOnly} />;
}

function Keyboard({ readOnly = false, children }: { readOnly?: boolean; children: ReactNode }) {
  useKeyboard(readOnly);
  return <>{children}</>;
}

const actionSelector = (layout: Layout) => (layout === 'page' ? '.sec-actions' : '.gcard-actions');
const hintSelector = (layout: Layout) => (layout === 'page' ? '.sec-keys' : '.gcard-keys');

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

async function settleFocus(): Promise<void> {
  await act(async () => {
    await nextFrame();
    await nextFrame();
  });
}

function elementFor(ref: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
  if (!element) throw new Error(`no element for ${ref}`);
  return element;
}

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function comboEvents(combo: KeyCombo): Array<{ key: string; init: KeyboardEventInit }> {
  const keys = Array.isArray(combo.key) ? combo.key : [combo.key];
  return keys.map((key) => ({
    key,
    init: {
      metaKey: combo.mod === true,
      ctrlKey: combo.ctrl === true,
      shiftKey: combo.shift === true,
      altKey: combo.alt === true,
    },
  }));
}

function observable() {
  const state = getState();
  return {
    selectedRef: state.selectedRef,
    view: state.view,
    layout: state.layout,
    contentsOpen: state.contentsOpen,
    marginOpen: state.marginOpen,
    contextHighlight: state.contextHighlight,
    openRunId: state.openRunId,
    switcherOpen: state.switcherOpen,
    shortcutSheetOpen: state.shortcutSheetOpen,
    editingRef: state.editingRef,
  };
}

const appearance = () => ({
  mode: 'system' as const,
  palette: 'neutral' as const,
  accent: 'blue' as const,
  onMode: vi.fn(),
  onPalette: vi.fn(),
  onAccent: vi.fn(),
});

afterEach(() => {
  cleanup();
  act(() => sectionActionsMenu.close());
});

describe('only the selected section carries its buttons (perf item 5, keyboard first)', () => {
  it('mounts the section controls and their key hints on nothing but the selection, in both layouts', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 6 }), fc.constantFrom<Layout>('page', 'columns'), (moves, layout) => {
        load(layout);
        const view = render(<View layout={layout} readOnly={false} />);
        expect(view.container.querySelectorAll(actionSelector(layout))).toHaveLength(0);
        expect(view.container.querySelectorAll(hintSelector(layout))).toHaveLength(0);
        for (const move of moves) {
          const ref = SECTIONS[move % SECTIONS.length];
          act(() => actions.select(ref));
          const holders = [...view.container.querySelectorAll<HTMLElement>(actionSelector(layout))];
          expect(holders).toHaveLength(1);
          expect(holders[0].closest<HTMLElement>('[data-ref]')?.dataset.ref).toBe(ref);
          expect(elementFor(ref)).toHaveAttribute('aria-current', 'true');
          const buttons = within(holders[0]).getAllByRole('button');
          expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
            'Run this section',
            'Edit this section',
            'More actions',
          ]);
          expect(buttons.map((button) => button.getAttribute('aria-keyshortcuts'))).toEqual(['r', 'Enter', 'm']);
          const hints = [...elementFor(ref).querySelectorAll<HTMLElement>(`${hintSelector(layout)} .key-hint`)];
          expect(hints.map((hint) => hint.textContent)).toEqual(['EnterEdit', 'rRun', 'mMore']);
        }
        view.unmount();
      }),
      { numRuns: 6 }
    );
  }, 30_000);

  it('lets a click select the section and bring its buttons', () => {
    load('page');
    const view = render(<View layout="page" readOnly={false} />);
    fireEvent.click(view.container.querySelector('[data-ref="01-keys#b"] .sec-title')!);
    expect(getState().selectedRef).toBe('01-keys#b');
    expect(view.container.querySelectorAll('.sec-actions')).toHaveLength(1);
    expect(view.container.querySelector('[data-ref="01-keys#b"] .sec-actions')).not.toBeNull();
    view.unmount();
  });

  it('shows no controls and no edit hints in reading mode, whichever section is selected', () => {
    for (const layout of ['page', 'columns'] as const) {
      load(layout, true);
      const view = render(<View layout={layout} readOnly />);
      for (const ref of SECTIONS) {
        act(() => actions.select(ref));
        expect(view.container.querySelectorAll(actionSelector(layout))).toHaveLength(0);
        expect(view.container.querySelectorAll(hintSelector(layout))).toHaveLength(0);
        expect(view.container.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(0);
      }
      expect(screen.queryByRole('button', { name: 'Edit this section' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Run this section' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
      view.unmount();
    }
  });
});

describe('a selection made by keyboard can reach everything the buttons and their menu offer', () => {
  it.each(['page', 'columns'] as const)('focuses the section the keyboard moved to, and Tab then reaches its buttons in %s', async (layout) => {
    const user = userEvent.setup();
    load(layout);
    render(
      <Keyboard>
        <View layout={layout} readOnly={false} />
      </Keyboard>
    );
    press('ArrowDown');
    expect(getState().selectedRef).toBe('01-keys#one');
    press('ArrowRight');
    expect(getState().selectedRef).toBe('01-keys#a');
    await settleFocus();
    const selected = elementFor('01-keys#a');
    expect(selected).toHaveAttribute('aria-current', 'true');
    expect(selected).toHaveAttribute('aria-label', 'A');
    expect(document.activeElement).toBe(selected);

    await user.tab();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Run this section');
    await user.tab();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Edit this section');
    await user.tab();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('More actions');
  });

  it.each(['page', 'columns'] as const)('opens the selected section’s menu with M, focuses its items, and returns focus to the section on Escape in %s', async (layout) => {
    const user = userEvent.setup();
    load(layout);
    const view = render(
      <Keyboard>
        <View layout={layout} readOnly={false} />
      </Keyboard>
    );
    act(() => actions.select('01-keys#a'));
    await settleFocus();
    const selected = elementFor('01-keys#a');
    press('m');
    const menu = await screen.findByRole('menu');
    expect(menu.contains(document.activeElement)).toBe(true);

    const section = getState().spec.sectionByRef.get('01-keys#a')!;
    const enabled = sectionMenu(section)
      .filter((item) => !item.disabled)
      .map((item) => item.label);
    const itemLabels: string[] = [];
    for (let index = 0; index < enabled.length; index++) {
      const focused = document.activeElement?.closest('[role="menuitem"]');
      if (focused) itemLabels.push(focused.querySelector('[data-slot="menu-label"]')?.textContent ?? '');
      if (index < enabled.length - 1) await user.keyboard('{ArrowDown}');
    }
    expect(itemLabels).toEqual(enabled);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await settleFocus();
    expect(document.activeElement).toBe(selected);
    expect(selected).toHaveAttribute('aria-label', 'A');
    view.unmount();
  });

  it('lists every menu item and hint the same in both layouts', async () => {
    const user = userEvent.setup();
    for (const layout of ['page', 'columns'] as const) {
      load(layout);
      const view = render(
        <Keyboard>
          <View layout={layout} readOnly={false} />
        </Keyboard>
      );
      act(() => actions.select('01-keys#a'));
      const selected = elementFor('01-keys#a');
      await user.click(within(selected).getByRole('button', { name: 'More actions' }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem').map((item) => item.querySelector('[data-slot="menu-label"]')?.textContent)).toEqual(
        sectionMenu(getState().spec.sectionByRef.get('01-keys#a')!).map((item) => item.label)
      );
      for (const id of ['add-above', 'add-below', 'add-subsection', 'move-up', 'move-down']) {
        expect(within(menu).getByText(shortcutKeys(id))).toBeInTheDocument();
      }
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      view.unmount();
    }
  });

  it.each(['page', 'columns'] as const)('runs every hinted menu action from its listed key in %s', (layout) => {
    const cases: Array<{ id: string; spy: ReturnType<typeof vi.fn>; args: unknown[] }> = [
      { id: 'add-above', spy: mocked(actions.addSectionAbove), args: ['01-keys#a'] },
      { id: 'add-below', spy: mocked(actions.addSection), args: ['01-keys#a', false] },
      { id: 'add-subsection', spy: mocked(actions.addSection), args: ['01-keys#a', true] },
      { id: 'move-up', spy: mocked(actions.reorderSection), args: ['01-keys#a', 'up'] },
      { id: 'move-down', spy: mocked(actions.reorderSection), args: ['01-keys#a', 'down'] },
    ];
    for (const scenario of cases) {
      load(layout);
      const view = render(
        <Keyboard>
          <View layout={layout} readOnly={false} />
        </Keyboard>
      );
      act(() => actions.select('01-keys#a'));
      const shortcut = SHORTCUTS.find((candidate) => candidate.id === scenario.id) as Shortcut;
      for (const event of comboEvents(shortcut.combos[0])) {
        scenario.spy.mockClear();
        press(event.key, event.init);
        expect(scenario.spy).toHaveBeenCalledWith(...scenario.args);
      }
      view.unmount();
    }
  });
});

describe('one table holds the keys the keyboard reads and the sheet shows', () => {
  it('lists exactly the shortcuts the keyboard handles, grouped, with the keys the table gives', async () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page' });
    const view = render(
      <Keyboard>
        <ShortcutSheet readOnly={false} />
      </Keyboard>
    );
    act(() => setState({ shortcutSheetOpen: true }));
    await screen.findByRole('dialog');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-shortcut]')];
    expect(rows.map((row) => row.dataset.shortcut)).toEqual(SHORTCUTS.map((shortcut) => shortcut.id));
    for (const shortcut of SHORTCUTS) {
      const row = document.querySelector<HTMLElement>(`[data-shortcut="${shortcut.id}"]`);
      expect(row?.dataset.keys).toBe(shortcutKeys(shortcut.id));
      expect(row?.textContent).toContain(shortcut.label);
    }
    view.unmount();
  });

  it('opens the sheet with ? and from the one top bar entry', async () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page' });
    const sheet = render(
      <Keyboard>
        <ShortcutSheet readOnly={false} />
      </Keyboard>
    );
    press('?', { shiftKey: true });
    expect(getState().shortcutSheetOpen).toBe(true);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    act(() => setState({ shortcutSheetOpen: false }));
    sheet.unmount();

    render(
      <Keyboard>
        <TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />
      </Keyboard>
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(getState().shortcutSheetOpen).toBe(true);
  });

  it('acts on every key in the table, in both layouts, and on no other key', () => {
    for (const layout of ['page', 'columns'] as const) {
      for (const shortcut of SHORTCUTS) {
        for (const combo of shortcut.combos) {
          for (const event of comboEvents(combo)) {
            load(layout);
            const view = render(
              <Keyboard>
                <View layout={layout} readOnly={false} />
              </Keyboard>
            );
            act(() => actions.select('01-keys#a'));
            setState({ contextHighlight: true, openRunId: 'run-1' });
            const before = observable();
            const fired = press(event.key, event.init);
            const after = observable();
            expect({ id: shortcut.id, key: event.key, handled: fired.defaultPrevented || JSON.stringify(after) !== JSON.stringify(before) }).toEqual({
              id: shortcut.id,
              key: event.key,
              handled: true,
            });
            act(() => sectionActionsMenu.close());
            view.unmount();
          }
        }
      }
    }
    load('page');
    render(
      <Keyboard>
        <View layout="page" readOnly={false} />
      </Keyboard>
    );
    act(() => actions.select('01-keys#a'));
    const before = observable();
    const fired = press('q');
    expect(fired.defaultPrevented).toBe(false);
    expect(observable()).toEqual(before);
  }, 30_000);
});
