import { useEffect } from 'react';
import { getState } from '../../store/store';
import { SHORTCUTS, shortcutMatches, type Shortcut } from './shortcuts';

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable;
}

const OWNS_ITS_KEYS = [
  '[role="menu"]',
  '[role="menubar"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="tablist"]',
  '[role="tree"]',
  '[role="radiogroup"]',
  '[role="toolbar"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '.draft',
].join(', ');

function ownsItsKeys(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(OWNS_ITS_KEYS) !== null;
}

function press(shortcut: Shortcut, event: KeyboardEvent, readOnly: boolean): boolean {
  if (shortcut.needsEdit === true && readOnly) return false;
  const state = getState();
  const context = { event, state, readOnly };
  if (shortcut.when && !shortcut.when(context)) return false;
  if (!shortcutMatches(shortcut, event)) return false;
  if (shortcut.prevent) event.preventDefault();
  shortcut.run(context);
  return true;
}

export function useKeyboard(readOnly: boolean): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const global = SHORTCUTS.filter((shortcut) => shortcut.global);
      for (const shortcut of global) if (press(shortcut, event, readOnly)) return;

      const state = getState();
      if (state.switcherOpen || state.shortcutSheetOpen || event.defaultPrevented || isTyping(event.target) || ownsItsKeys(event.target)) return;

      for (const shortcut of SHORTCUTS) {
        if (shortcut.global) continue;
        if (press(shortcut, event, readOnly)) return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readOnly]);
}
