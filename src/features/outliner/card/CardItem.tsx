import React, { useRef, useEffect, useLayoutEffect } from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode, ActiveHighlightStyle } from '../../../types';
import { HIGHLIGHT_STYLES } from './highlightStyles';
import { CardToolbar } from './CardToolbar';
import { CardView } from './CardView';
import { CardEditor } from './CardEditor';
import { Plus } from 'lucide-react';

export interface CardItemProps {
  card: CardNode;
  allCards: Record<string, CardNode>;
  isDocRoot?: boolean;
  hierarchicalNumber?: string;
  isActive: boolean;
  isAncestor: boolean;
  isDescendantOfActive?: boolean;
  isEditing: boolean;
  documentMode: DocumentMode;
  backlinks?: string[];
  childCount: number;
  onSelect: () => void;
  onStartEditing: () => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: { title?: string; body?: string; status?: CardStatus; role?: CardRole }) => void;
  onAddChild: () => void;
  onAddSibling: () => void;
  onDelete: () => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onFollowLink?: (cardId: string) => void;
  onOpenDecompose?: (card: CardNode) => void;
  isFirst?: boolean;
  isLast?: boolean;
  isGroupFirst?: boolean;
  isGroupLast?: boolean;
  draftState?: {
    title: string;
    body: string;
    status: CardStatus;
    role?: CardRole;
  } | null;
  onHeightChange?: (id: string, height: number) => void;
  activeHighlightStyle?: ActiveHighlightStyle;
  readOnly?: boolean;
}

export const CardItem: React.FC<CardItemProps> = ({
  card,
  allCards,
  isDocRoot = false,
  hierarchicalNumber,
  isActive,
  isAncestor,
  isDescendantOfActive = false,
  isEditing,
  documentMode,
  childCount,
  onSelect,
  onStartEditing,
  onCommitEditing,
  onCancelEditing,
  onUpdateDraft,
  onAddChild,
  onAddSibling,
  onDelete,
  onMoveOrder,
  onFollowLink,
  onOpenDecompose,
  isFirst = true,
  isGroupFirst = true,
  isGroupLast = true,
  draftState,
  onHeightChange,
  activeHighlightStyle = 'blue',
  readOnly = false,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const initialFocusTargetRef = useRef<'title' | 'body' | null>(null);

  // Measure height dynamically for 2D canvas column centering
  useLayoutEffect(() => {
    if (cardRef.current && onHeightChange) {
      const h = cardRef.current.offsetHeight;
      if (h > 0) {
        onHeightChange(card.id, h);
      }
    }
  }, [card.id, onHeightChange, card.title, card.body, card.status, card.role, isEditing, draftState, readOnly]);

  useEffect(() => {
    if (!cardRef.current || !onHeightChange) return;
    const el = cardRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight);
        if (h > 0) {
          onHeightChange(card.id, h);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [card.id, onHeightChange]);

  // Click-outside listener while editing to cleanly commit changes
  useEffect(() => {
    if (!isEditing) return;

    const handlePointerDownOutside = (e: MouseEvent | TouchEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onCommitEditing();
      }
    };

    document.addEventListener('mousedown', handlePointerDownOutside);
    document.addEventListener('touchstart', handlePointerDownOutside);
    return () => {
      document.removeEventListener('mousedown', handlePointerDownOutside);
      document.removeEventListener('touchstart', handlePointerDownOutside);
    };
  }, [isEditing, onCommitEditing]);

  const activeHighlight = HIGHLIGHT_STYLES[activeHighlightStyle] || HIGHLIGHT_STYLES.blue;
  const stackClasses = !isFirst ? '-mt-[1px]' : '';

  const groupCornerClasses = [
    isGroupFirst ? 'is-group-first' : 'is-group-middle',
    isGroupLast ? 'is-group-last' : '',
    !readOnly && childCount > 0 ? 'has-children-stack' : '',
    isEditing && !readOnly ? 'is-editing-card' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // Gingko Writer-inspired tactile index-card surface states (or seamless borderless reader in readOnly mode)
  let surfaceClasses = '';
  if (readOnly) {
    surfaceClasses =
      'is-read-only-card bg-transparent dark:bg-transparent border border-transparent opacity-100 shadow-none ring-0 cursor-text select-text';
  } else if (isActive) {
    surfaceClasses = `${activeHighlight.surfaceClasses} is-lineage-card`;
  } else if (isAncestor) {
    surfaceClasses =
      'is-lineage-card skeuo-card-lineage bg-white dark:bg-zinc-900 border border-stone-300/95 dark:border-zinc-700/95 z-10 opacity-100';
  } else if (isDescendantOfActive) {
    surfaceClasses =
      'is-focused-child-card skeuo-card-child bg-white dark:bg-zinc-900 border border-stone-300/90 dark:border-zinc-700/90 z-10 opacity-100';
  } else {
    surfaceClasses =
      'is-unfocused-card skeuo-card-unfocused bg-stone-100/80 dark:bg-zinc-900/65 hover:bg-white/95 dark:hover:bg-zinc-900/90 border border-stone-300/75 dark:border-zinc-800/80 z-0 opacity-75 hover:opacity-100';
  }

  const charLength = isDocRoot
    ? (card.title?.length || 0) +
      Object.values(allCards).reduce((sum, c) => sum + (c.title?.length || 0) + (c.body?.length || 0), 0)
    : (card.title?.length || 0) + (card.body?.length || 0);
  const tokenEstimate = Math.ceil(charLength / 4);

  const isPlainMode = documentMode === 'plain';

  return (
    <div
      ref={cardRef}
      id={`card-node-${card.id}`}
      onClick={() => {
        if (!readOnly && !isActive) {
          onSelect();
        }
      }}
      className={`skeuo-card group relative transition-all duration-200 ${stackClasses} ${groupCornerClasses} ${surfaceClasses} p-4 md:p-4.5 mb-0 select-text`}
    >
      {/* Active Selection Tactile Brass/Ink Index Tab Indicator */}
      {!readOnly && isActive && !isPlainMode && (
        <div
          className="absolute top-2.5 right-2.5 flex items-center gap-1.5 pointer-events-none transition-opacity z-20"
          title="Currently Focused Card"
        >
          <span
            className={`hidden sm:inline text-[9px] font-mono uppercase tracking-wider font-bold px-1.5 py-0.5 rounded-[3px] ${activeHighlight.badgeBg} ${activeHighlight.badgeText}`}
          >
            Focused
          </span>
        </div>
      )}

      {/* 1. Header Toolbar (hidden in Read-Only mode to focus on text content) */}
      {!readOnly && (
        <CardToolbar
          status={draftState?.status ?? card.status}
          role={draftState?.role ?? card.role}
          documentMode={documentMode}
          isDocRoot={isDocRoot}
          hierarchicalNumber={hierarchicalNumber}
          charLength={charLength}
          tokenEstimate={tokenEstimate}
          childCount={childCount}
          onUpdateStatus={(status) => onUpdateDraft({ status })}
          onUpdateRole={(role) => onUpdateDraft({ role })}
          onMoveOrder={onMoveOrder}
          onDelete={onDelete}
          onAddSibling={onAddSibling}
          onAddChild={onAddChild}
          onOpenDecompose={!isDocRoot && onOpenDecompose ? () => onOpenDecompose(card) : undefined}
        />
      )}

      {/* 2. Inline Editing vs View Mode */}
      {isEditing && !readOnly ? (
        <CardEditor
          initialTitle={card.title}
          initialBody={card.body}
          draftTitle={draftState?.title}
          draftBody={draftState?.body}
          allCards={allCards}
          currentCardId={card.id}
          isDocRoot={isDocRoot}
          initialFocusTarget={initialFocusTargetRef.current}
          onUpdateDraft={onUpdateDraft}
          onCommit={onCommitEditing}
          onCancel={onCancelEditing}
        />
      ) : (
        <CardView
          title={card.title}
          body={card.body}
          isDocRoot={isDocRoot}
          readOnly={readOnly}
          onStartEditing={(target) => {
            if (readOnly) return;
            initialFocusTargetRef.current = target;
            onStartEditing();
          }}
          onFollowLink={readOnly ? undefined : onFollowLink}
        />
      )}

      {/* Quick Add Child tactile tab pointing to next column on right edge (only shown on focused/active card when not readOnly) */}
      {!readOnly && isActive && !isEditing && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAddChild();
          }}
          className="skeuo-edge-tab skeuo-btn-primary absolute -right-3.5 top-1/2 -translate-y-1/2 z-30 flex items-center gap-1 px-2 py-0.5 text-white rounded-full text-[10px] font-semibold transition-transform hover:scale-105 cursor-pointer opacity-100"
          title="Add Child Card in next column (Mod + Right Arrow)"
        >
          <Plus className="w-3 h-3" />
          <span className="hidden sm:inline">Child</span>
        </button>
      )}

      {/* Quick Add Sibling tactile tab below card on bottom edge (only shown on focused/active non-root card when not readOnly) */}
      {!readOnly && isActive && !isEditing && !isDocRoot && (
        <div className="absolute -bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center transition-transform opacity-100">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddSibling();
            }}
            className="skeuo-edge-tab skeuo-btn inline-flex items-center gap-1 px-2.5 py-0.5 bg-white dark:bg-zinc-800 text-stone-700 dark:text-zinc-200 border border-stone-300 dark:border-zinc-600 rounded-full text-[10px] font-semibold transition-transform hover:scale-105 cursor-pointer"
            title="Add Sibling Card below (Mod + Enter)"
          >
            <Plus className="w-3 h-3 text-amber-600 dark:text-amber-400" />
            <span>Sibling</span>
          </button>
        </div>
      )}
    </div>
  );
};
