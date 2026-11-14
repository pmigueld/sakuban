import { useEffect } from 'react';
import {
  addSection,
  addSectionAbove,
  move,
  moveInColumn,
  openMargin,
  openRun,
  reorderSection,
  setSwitcherOpen,
  startEditing,
  toggleContents,
  toggleContextHighlight,
  toggleMargin,
} from '../../store/actions';
import { getState } from '../../store/store';

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable;
}

/**
 * Document-wide shortcuts. Arrow keys walk the tree the way Gingko does: up and down through the
 * document, left to the parent, right into the first subsection.
 */
export function useKeyboard(readOnly: boolean): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;

      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSwitcherOpen(!getState().switcherOpen);
        return;
      }

      const state = getState();
      if (state.switcherOpen || isTyping(event.target)) return;
      // Alt with an arrow moves the selected section among its siblings, as it does in Gingko.
      if (event.altKey) {
        if (!mod && !readOnly && state.view === 'document' && state.selectedRef && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault();
          void reorderSection(state.selectedRef, event.key === 'ArrowUp' ? 'up' : 'down');
        }
        return;
      }
      // A focused button or link keeps its own Enter and Space.
      const onControl = event.target instanceof HTMLElement && event.target.closest('button, a, [role="menu"]') !== null;

      if (event.key === 'Escape') {
        if (state.openRunId) openRun(null);
        else if (state.contextHighlight) toggleContextHighlight();
        return;
      }
      if (!mod && event.key === '[') return void toggleContents();
      if (!mod && event.key === ']') return void toggleMargin();
      if (state.view !== 'document') return;

      const ref = state.selectedRef;
      if (mod && event.key === 'Enter') {
        if (ref && !readOnly) {
          event.preventDefault();
          void (event.shiftKey ? addSectionAbove(ref) : addSection(ref, false));
        }
        return;
      }
      if (mod && event.key === 'ArrowRight') {
        if (ref && !readOnly) {
          event.preventDefault();
          void addSection(ref, true);
        }
        return;
      }
      if (mod || event.shiftKey) return;

      // In columns, up and down stay in the column; on the page they follow reading order.
      const columns = state.layout === 'columns';
      switch (event.key) {
        case 'ArrowUp':
        case 'k':
          event.preventDefault();
          if (columns) moveInColumn('up');
          else move('prev');
          break;
        case 'ArrowDown':
        case 'j':
          event.preventDefault();
          if (columns) moveInColumn('down');
          else move('next');
          break;
        case 'ArrowLeft':
        case 'h':
          event.preventDefault();
          move('parent');
          break;
        case 'ArrowRight':
        case 'l':
          event.preventDefault();
          move('child');
          break;
        case 'Enter':
          if (ref && !readOnly && !onControl) {
            event.preventDefault();
            startEditing(ref);
          }
          break;
        case 'r':
          if (ref) openMargin('runs');
          break;
        case 'x':
          if (ref) toggleContextHighlight();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readOnly]);
}
