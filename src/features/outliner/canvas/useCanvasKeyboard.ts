import { useEffect } from 'react';
import { DOC_ROOT_ID } from '../../../types';

export interface UseCanvasKeyboardParams {
  readOnly?: boolean;
  editingCardId: string | null;
  activeCardId: string;
  onSelectCard?: (id: string) => void;
  onAddSibling: (belowCardId: string) => void;
  onAddChild: (parentCardId: string) => void;
  onStartEditing: (id?: string) => void;
  onDeleteCard: (id: string) => void;
  onOpenInspectSlice?: (scope?: 'active' | 'all') => void;
  onNavUp: () => void;
  onNavDown: () => void;
  onNavLeft: () => void;
  onNavRight: () => void;
}

export function useCanvasKeyboard({
  readOnly = false,
  editingCardId,
  activeCardId,
  onSelectCard,
  onAddSibling,
  onAddChild,
  onStartEditing,
  onDeleteCard,
  onOpenInspectSlice,
  onNavUp,
  onNavDown,
  onNavLeft,
  onNavRight,
}: UseCanvasKeyboardParams) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (readOnly || editingCardId) return;

      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      // Mod+Enter -> Add Sibling below active card (except on Document Root card)
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (activeCardId !== DOC_ROOT_ID) {
          onAddSibling(activeCardId);
        }
        return;
      }

      // Mod+A -> Select Document Root card (Select All / Entire Document)
      if ((e.key === 'a' || e.key === 'A') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onSelectCard?.(DOC_ROOT_ID);
        return;
      }

      // Mod+ArrowRight -> Add Child card in Column N+1
      if (e.key === 'ArrowRight' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onAddChild(activeCardId);
        return;
      }

      // Enter -> Start editing active card
      if (e.key === 'Enter') {
        e.preventDefault();
        onStartEditing(activeCardId);
        return;
      }

      // Delete or Backspace -> Delete active card when not editing text (except Document Root card)
      if (
        (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) &&
        activeCardId &&
        activeCardId !== DOC_ROOT_ID
      ) {
        e.preventDefault();
        onDeleteCard(activeCardId);
        return;
      }

      // Arrow navigation
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        onNavUp();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        onNavDown();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onNavLeft();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onNavRight();
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    readOnly,
    editingCardId,
    activeCardId,
    onSelectCard,
    onNavUp,
    onNavDown,
    onNavLeft,
    onNavRight,
    onStartEditing,
    onAddSibling,
    onAddChild,
    onDeleteCard,
    onOpenInspectSlice,
  ]);
}
