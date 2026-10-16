import React, { useRef, useEffect, useLayoutEffect } from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode, ActiveHighlightStyle } from '../../../types';
import { HIGHLIGHT_STYLES } from './highlightStyles';
import { CardToolbar } from './CardToolbar';
import { CardView } from './CardView';
import { CardEditor } from './CardEditor';

export interface CardItemProps {
  card: CardNode;
  allCards: Record<string, CardNode>;
  hierarchicalNumber?: string;
  isActive: boolean;
  isAncestor: boolean;
  isDescendantOfActive?: boolean;
  isEditing: boolean;
  documentMode: DocumentMode;
  zenMode?: boolean;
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
  draftState?: {
    title: string;
    body: string;
    status: CardStatus;
    role?: CardRole;
  } | null;
  onHeightChange?: (id: string, height: number) => void;
  activeHighlightStyle?: ActiveHighlightStyle;
}

export const CardItem: React.FC<CardItemProps> = ({
  card,
  allCards,
  hierarchicalNumber,
  isActive,
  isAncestor,
  isDescendantOfActive = false,
  isEditing,
  documentMode,
  zenMode = true,
  childCount,
  onSelect,
  onStartEditing,
  onCommitEditing,
  onCancelEditing,
  onUpdateDraft,
  onDelete,
  onMoveOrder,
  onFollowLink,
  isFirst = true,
  draftState,
  onHeightChange,
  activeHighlightStyle = 'blue',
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
  }, [card.id, onHeightChange, card.title, card.body, card.status, card.role, isEditing, draftState]);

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

  // Minimal borders and clean flat surfaces
  let surfaceClasses = '';
  if (isActive) {
    surfaceClasses = `${activeHighlight.surfaceClasses} is-lineage-card`;
  } else if (isAncestor) {
    surfaceClasses =
      'is-lineage-card bg-white dark:bg-zinc-900 border border-stone-300/90 dark:border-zinc-700/90 border-l-[4px] border-l-amber-500 dark:border-l-amber-400 opacity-100';
  } else if (isDescendantOfActive) {
    surfaceClasses =
      'is-focused-child-card bg-white dark:bg-zinc-900 border border-stone-300/80 dark:border-zinc-700/80 border-l-[3px] border-l-amber-400 dark:border-l-amber-400 opacity-100';
  } else {
    surfaceClasses =
      'bg-white/60 dark:bg-zinc-900/50 hover:bg-white/90 dark:hover:bg-zinc-900/80 border border-stone-200/70 dark:border-zinc-800/70 border-l-[4px] border-l-transparent opacity-60 hover:opacity-95';
  }

  const charLength = (card.title?.length || 0) + (card.body?.length || 0);
  const tokenEstimate = Math.ceil(charLength / 4);

  return (
    <div
      ref={cardRef}
      id={`card-node-${card.id}`}
      onClick={() => {
        if (!isActive) {
          onSelect();
        }
      }}
      className={`group relative transition-all duration-150 rounded-none ${stackClasses} ${surfaceClasses} p-3.5 md:p-4 mb-0 select-text`}
    >
      {/* Active Selection Glowing Pip Indicator */}
      {isActive && (
        <div
          className={`absolute top-2.5 right-2.5 flex items-center gap-1.5 pointer-events-none transition-opacity z-20 ${
            zenMode ? 'group-hover:opacity-0' : ''
          }`}
          title="Currently Selected Card"
        >
          <span className="relative flex h-2 w-2">
            <span
              className={`animate-ping absolute inline-flex h-full w-full rounded-full ${activeHighlight.pingClass} opacity-75`}
            />
            <span
              className={`relative inline-flex rounded-full h-2 w-2 ${activeHighlight.dotClass} shadow-xs`}
            />
          </span>
          {!zenMode && (
            <span
              className={`hidden sm:inline text-[9px] font-mono uppercase tracking-wider font-bold px-1 py-0.2 rounded ${activeHighlight.badgeBg} ${activeHighlight.badgeText}`}
            >
              Active
            </span>
          )}
        </div>
      )}

      {/* 1. Header Toolbar (Metadata pills in standard mode, hover tools in zen mode) */}
      <CardToolbar
        status={draftState?.status ?? card.status}
        role={draftState?.role ?? card.role}
        documentMode={documentMode}
        zenMode={zenMode}
        hierarchicalNumber={hierarchicalNumber}
        charLength={charLength}
        tokenEstimate={tokenEstimate}
        childCount={childCount}
        onUpdateStatus={(status) => onUpdateDraft({ status })}
        onUpdateRole={(role) => onUpdateDraft({ role })}
        onMoveOrder={onMoveOrder}
        onDelete={onDelete}
      />

      {/* 2. Inline Editing vs View Mode */}
      {isEditing ? (
        <CardEditor
          initialTitle={card.title}
          initialBody={card.body}
          draftTitle={draftState?.title}
          draftBody={draftState?.body}
          allCards={allCards}
          currentCardId={card.id}
          initialFocusTarget={initialFocusTargetRef.current}
          onUpdateDraft={onUpdateDraft}
          onCommit={onCommitEditing}
          onCancel={onCancelEditing}
        />
      ) : (
        <CardView
          title={card.title}
          body={card.body}
          onStartEditing={(target) => {
            initialFocusTargetRef.current = target;
            onStartEditing();
          }}
          onFollowLink={onFollowLink}
        />
      )}
    </div>
  );
};
