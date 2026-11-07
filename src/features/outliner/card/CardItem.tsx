import React, { useRef, useEffect, useLayoutEffect } from 'react';
import { Plus } from 'lucide-react';
import { CardDraft, CardNode, DraftPatch, DocumentMode } from '../../../types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CardToolbar } from './CardToolbar';
import { CardView } from './CardView';
import { CardEditor } from './CardEditor';
import { CardMeta } from './CardMeta';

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
  childCount: number;
  /** Space above this card in its column (keeps layout math and rendering in sync). */
  gapAbove?: number;
  searchTerms?: string[];
  onSelect: () => void;
  onStartEditing: () => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: DraftPatch) => void;
  onAddChild: () => void;
  onAddSibling: () => void;
  onDelete: () => void;
  onMoveOrder: (direction: 'up' | 'down') => void;
  onFollowLink?: (cardId: string) => void;
  onOpenDecompose?: (card: CardNode) => void;
  onReleaseClaim?: () => void;
  draftState?: CardDraft | null;
  onHeightChange?: (id: string, height: number) => void;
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
  gapAbove = 0,
  searchTerms,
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
  onReleaseClaim,
  draftState,
  onHeightChange,
  readOnly = false,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const initialFocusTargetRef = useRef<'title' | 'body' | null>(null);

  // Measure height so the canvas can align columns to their parents.
  useLayoutEffect(() => {
    if (cardRef.current && onHeightChange) {
      const h = cardRef.current.offsetHeight;
      if (h > 0) onHeightChange(card.id, h);
    }
  }, [card, onHeightChange, isEditing, draftState, readOnly]);

  useEffect(() => {
    if (!cardRef.current || !onHeightChange) return;
    const el = cardRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight);
        if (h > 0) onHeightChange(card.id, h);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [card.id, onHeightChange]);

  // Commit when clicking outside the card while editing (ignoring popovers/menus in portals).
  useEffect(() => {
    if (!isEditing) return;
    const handlePointerDownOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement;
      if (cardRef.current?.contains(target)) return;
      if (target.closest('[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"]')) return;
      onCommitEditing();
    };
    document.addEventListener('mousedown', handlePointerDownOutside);
    document.addEventListener('touchstart', handlePointerDownOutside);
    return () => {
      document.removeEventListener('mousedown', handlePointerDownOutside);
      document.removeEventListener('touchstart', handlePointerDownOutside);
    };
  }, [isEditing, onCommitEditing]);

  const charLength = isDocRoot
    ? (card.title?.length || 0) +
      Object.values(allCards).reduce((sum, c) => sum + (c.title?.length || 0) + (c.body?.length || 0), 0)
    : (card.title?.length || 0) + (card.body?.length || 0);
  const tokenEstimate = Math.ceil(charLength / 4);

  return (
    <div
      ref={cardRef}
      id={`card-node-${card.id}`}
      data-state={isActive ? 'active' : isAncestor ? 'lineage' : isDescendantOfActive ? 'descendant' : 'idle'}
      onClick={() => {
        if (!readOnly && !isActive) onSelect();
      }}
      style={{ marginTop: gapAbove }}
      className={cn(
        'group relative rounded-lg border bg-card text-card-foreground p-4 transition-[opacity,box-shadow,border-color] duration-150',
        readOnly && 'border-transparent bg-transparent shadow-none select-text',
        !readOnly && childCount > 0 && 'card-stack',
        !readOnly && isEditing && 'border-primary ring-2 ring-primary/25 shadow-lg',
        !readOnly && !isEditing && isActive && 'border-highlight ring-2 ring-highlight/25 shadow-lg',
        !readOnly && !isActive && !isEditing && (isAncestor || isDescendantOfActive) && 'shadow-sm',
        !readOnly && !isActive && !isEditing && !isAncestor && !isDescendantOfActive &&
          'opacity-60 shadow-xs hover:opacity-100'
      )}
    >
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
          showActions={isActive}
          onUpdateStatus={(status) => onUpdateDraft({ status })}
          onUpdateRole={(role) => onUpdateDraft({ role })}
          onMoveOrder={onMoveOrder}
          onDelete={onDelete}
          onAddSibling={onAddSibling}
          onAddChild={onAddChild}
          onOpenDecompose={!isDocRoot && onOpenDecompose ? () => onOpenDecompose(card) : undefined}
        />
      )}

      {isEditing && !readOnly ? (
        <CardEditor
          initialTitle={card.title}
          initialBody={card.body}
          draftTitle={draftState?.title}
          draftBody={draftState?.body}
          allCards={allCards}
          currentCardId={card.id}
          isDocRoot={isDocRoot}
          details={{
            acceptance: draftState?.acceptance ?? card.acceptance,
            outcome: draftState?.outcome ?? card.outcome,
            dependsOn: draftState?.dependsOn ?? card.dependsOn,
          }}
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
          searchTerms={searchTerms}
          onStartEditing={(target) => {
            if (readOnly) return;
            initialFocusTargetRef.current = target;
            onStartEditing();
          }}
          onFollowLink={readOnly ? undefined : onFollowLink}
        />
      )}
      {!isEditing && !isDocRoot && (
        <CardMeta
          card={card}
          allCards={allCards}
          readOnly={readOnly}
          onFollowLink={readOnly ? undefined : onFollowLink}
          onReleaseClaim={onReleaseClaim}
        />
      )}

      {!readOnly && isActive && !isEditing && (
        <Button
          type="button"
          size="xs"
          onClick={(e) => {
            e.stopPropagation();
            onAddChild();
          }}
          className="absolute -right-3 top-1/2 -translate-y-1/2 z-30 rounded-full shadow-md"
          title="Add child card (⌘→)"
        >
          <Plus />
          Child
        </Button>
      )}

      {!readOnly && isActive && !isEditing && !isDocRoot && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation();
            onAddSibling();
          }}
          className="absolute -bottom-3 left-1/2 -translate-x-1/2 z-30 rounded-full bg-card shadow-sm"
          title="Add sibling card below (⌘↵)"
        >
          <Plus />
          Sibling
        </Button>
      )}
    </div>
  );
};
