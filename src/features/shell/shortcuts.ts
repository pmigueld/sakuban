import { getSection } from '../../core';
import {
  addSection,
  addSectionAbove,
  move,
  moveInColumn,
  openMargin,
  openRun,
  reorderSection,
  redo,
  setShortcutSheetOpen,
  setSwitcherOpen,
  startEditing,
  toggleContents,
  toggleContextHighlight,
  toggleMargin,
  undo,
} from '../../store/actions';
import { getState } from '../../store/store';
import { focusSelectedElement, openSectionActionsMenu } from '../document/sectionActions';

export type ShortcutGroupName = 'Anywhere' | 'Moving' | 'Sections' | 'History' | 'Runs and context' | 'Columns and panels' | 'Help';

export const SHORTCUT_GROUPS: readonly ShortcutGroupName[] = [
  'Anywhere',
  'Moving',
  'Sections',
  'History',
  'Runs and context',
  'Columns and panels',
  'Help',
];

export interface KeyCombo {
  key: string | readonly string[];
  mod?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface ShortcutContext {
  event: KeyboardEvent;
  state: ReturnType<typeof getState>;
  readOnly: boolean;
}

export interface Shortcut {
  id: string;
  group: ShortcutGroupName;
  label: string;
  combos: readonly KeyCombo[];
  needsEdit?: boolean;
  when?: (context: ShortcutContext) => boolean;
  run: (context: ShortcutContext) => void;
  prevent?: boolean;
  global?: boolean;
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: 'Enter',
  Escape: 'Escape',
  ' ': 'Space',
};

function keyLabel(key: string): string {
  if (KEY_LABELS[key]) return KEY_LABELS[key];
  return key.length === 1 ? key.toUpperCase() : key;
}

function keyList(combo: KeyCombo): readonly string[] {
  return Array.isArray(combo.key) ? combo.key : [combo.key as string];
}

function comboMatches(combo: KeyCombo, event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase();
  const keys = keyList(combo);
  if (!keys.some((candidate) => candidate.toLowerCase() === key)) return false;
  if (!!combo.alt !== event.altKey) return false;
  if (combo.ctrl === true) {
    if (!event.ctrlKey || event.metaKey) return false;
  } else if (combo.mod === true) {
    if (!event.metaKey && !event.ctrlKey) return false;
  } else if (event.metaKey || event.ctrlKey) {
    return false;
  }
  if (keys.includes('?')) return true;
  return (combo.shift === true) === event.shiftKey;
}

export function shortcutMatches(shortcut: Shortcut, event: KeyboardEvent): boolean {
  return shortcut.combos.some((combo) => comboMatches(combo, event));
}

export function formatCombo(combo: KeyCombo): string {
  const keys = keyList(combo).map(keyLabel).join(' / ');
  const shift = combo.shift === true && !keyList(combo).includes('?');
  const modifiers = [combo.mod ? '⌘' : combo.ctrl ? 'Ctrl' : '', shift ? '⇧' : '', combo.alt ? '⌥' : '']
    .filter(Boolean)
    .join(' ');
  return modifiers ? `${modifiers} ${keys}` : keys;
}

export function shortcutCombos(shortcut: Shortcut): string[] {
  return shortcut.combos.map(formatCombo);
}

function find(id: string): Shortcut | undefined {
  return SHORTCUTS.find((shortcut) => shortcut.id === id);
}

export function shortcutKeys(id: string): string {
  const shortcut = find(id);
  return shortcut ? shortcutCombos(shortcut).join(' or ') : '';
}

export function shortcutKey(id: string): string {
  const shortcut = find(id);
  const first = shortcut?.combos[0];
  return first ? keyList(first)[0] : '';
}

export interface ShortcutGroup {
  name: ShortcutGroupName;
  rows: readonly Shortcut[];
}

export function shortcutGroups(readOnly = false): ShortcutGroup[] {
  return SHORTCUT_GROUPS.map((name) => ({
    name,
    rows: SHORTCUTS.filter((shortcut) => shortcut.group === name && (!readOnly || shortcut.needsEdit !== true)),
  })).filter((group) => group.rows.length > 0);
}

const inDocument = (context: ShortcutContext): boolean => context.state.view === 'document';

const onSelectedSection = (context: ShortcutContext): boolean => inDocument(context) && context.state.selectedRef !== null;

function sectionActionsAreMounted(state: ReturnType<typeof getState>): boolean {
  if (!state.selectedRef) return false;
  if (state.layout === 'columns') return true;
  const section = getSection(state.spec, state.selectedRef);
  return section !== null && state.rawChapterKey !== section.chapterKey;
}

const ENTER_BELONGS_TO = [
  'a[href]',
  'button',
  'summary',
  'input',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="treeitem"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

function enterBelongsTo(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ENTER_BELONGS_TO) !== null;
}

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: 'find',
    group: 'Anywhere',
    label: 'Find a chapter or section',
    combos: [{ key: 'k', mod: true }],
    global: true,
    prevent: true,
    run: () => {
      const state = getState();
      if (state.shortcutSheetOpen) {
        setShortcutSheetOpen(false);
        setSwitcherOpen(true);
        return;
      }
      setSwitcherOpen(!state.switcherOpen);
    },
  },
  {
    id: 'previous',
    group: 'Moving',
    label: 'The section above, or the card above in columns',
    combos: [{ key: ['ArrowUp', 'k'] }],
    when: inDocument,
    prevent: true,
    run: ({ state }) => {
      if (state.layout === 'columns') moveInColumn('up');
      else move('prev');
      focusSelectedElement();
    },
  },
  {
    id: 'next',
    group: 'Moving',
    label: 'The section below, or the card below in columns',
    combos: [{ key: ['ArrowDown', 'j'] }],
    when: inDocument,
    prevent: true,
    run: ({ state }) => {
      if (state.layout === 'columns') moveInColumn('down');
      else move('next');
      focusSelectedElement();
    },
  },
  {
    id: 'parent',
    group: 'Moving',
    label: 'The parent section',
    combos: [{ key: ['ArrowLeft', 'h'] }],
    when: inDocument,
    prevent: true,
    run: () => {
      move('parent');
      focusSelectedElement();
    },
  },
  {
    id: 'child',
    group: 'Moving',
    label: 'The first subsection',
    combos: [{ key: ['ArrowRight', 'l'] }],
    when: inDocument,
    prevent: true,
    run: () => {
      move('child');
      focusSelectedElement();
    },
  },
  {
    id: 'edit',
    group: 'Sections',
    label: 'Edit the selected section',
    combos: [{ key: 'Enter' }],
    needsEdit: true,
    when: (context) => onSelectedSection(context) && !enterBelongsTo(context.event.target),
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) startEditing(state.selectedRef);
    },
  },
  {
    id: 'more',
    group: 'Sections',
    label: 'Open the selected section’s actions',
    combos: [{ key: 'm' }],
    needsEdit: true,
    when: (context) => onSelectedSection(context) && context.state.editingRef === null && sectionActionsAreMounted(context.state),
    prevent: true,
    run: () => openSectionActionsMenu(),
  },
  {
    id: 'add-above',
    needsEdit: true,
    group: 'Sections',
    label: 'Add a section above',
    combos: [{ key: 'Enter', mod: true, shift: true }],
    when: onSelectedSection,
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) void addSectionAbove(state.selectedRef);
    },
  },
  {
    id: 'add-below',
    needsEdit: true,
    group: 'Sections',
    label: 'Add a section below',
    combos: [{ key: 'Enter', mod: true }],
    when: onSelectedSection,
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) void addSection(state.selectedRef, false);
    },
  },
  {
    id: 'add-subsection',
    needsEdit: true,
    group: 'Sections',
    label: 'Add a subsection',
    combos: [{ key: 'ArrowRight', mod: true }],
    when: onSelectedSection,
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) void addSection(state.selectedRef, true);
    },
  },
  {
    id: 'move-up',
    needsEdit: true,
    group: 'Sections',
    label: 'Move the section above its sibling',
    combos: [{ key: 'ArrowUp', alt: true }],
    when: onSelectedSection,
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) void reorderSection(state.selectedRef, 'up');
    },
  },
  {
    id: 'move-down',
    needsEdit: true,
    group: 'Sections',
    label: 'Move the section below its sibling',
    combos: [{ key: 'ArrowDown', alt: true }],
    when: onSelectedSection,
    prevent: true,
    run: ({ state }) => {
      if (state.selectedRef) void reorderSection(state.selectedRef, 'down');
    },
  },
  {
    id: 'undo',
    group: 'History',
    label: 'Undo the last change',
    combos: [{ key: 'z', mod: true }],
    needsEdit: true,
    prevent: true,
    run: () => void undo(),
  },
  {
    id: 'redo',
    group: 'History',
    label: 'Redo it',
    combos: [
      { key: 'z', mod: true, shift: true },
      { key: 'y', ctrl: true },
    ],
    needsEdit: true,
    prevent: true,
    run: () => void redo(),
  },
  {
    id: 'run',
    group: 'Runs and context',
    label: 'Show the selected section’s runs',
    combos: [{ key: 'r' }],
    when: onSelectedSection,
    run: () => openMargin('runs'),
  },
  {
    id: 'highlight',
    group: 'Runs and context',
    label: 'Highlight the context a run would receive',
    combos: [{ key: 'x' }],
    when: onSelectedSection,
    run: () => toggleContextHighlight(),
  },
  {
    id: 'contents',
    group: 'Columns and panels',
    label: 'Show or hide the contents column',
    combos: [{ key: '[' }],
    run: () => void toggleContents(),
  },
  {
    id: 'margin',
    group: 'Columns and panels',
    label: 'Show or hide the margin column',
    combos: [{ key: ']' }],
    run: () => void toggleMargin(),
  },
  {
    id: 'close',
    group: 'Columns and panels',
    label: 'Close a run, or stop highlighting',
    combos: [{ key: 'Escape' }],
    run: ({ state }) => {
      if (state.openRunId) openRun(null);
      else if (state.contextHighlight) toggleContextHighlight();
    },
  },
  {
    id: 'shortcuts',
    group: 'Help',
    label: 'This list of shortcuts',
    combos: [{ key: '?', shift: true }],
    prevent: true,
    run: () => setShortcutSheetOpen(true),
  },
];
