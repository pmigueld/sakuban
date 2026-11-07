import React from 'react';
import { Plus } from 'lucide-react';
import { CardDraft, CardNode, DraftPatch, DocumentMode, DOC_ROOT_ID } from '../../../types';
import { Button } from '@/components/ui/button';
import { CardItem } from '../card';
import { cardGap } from '../canvas/useCanvasLayout';

export interface ColumnProps {
  columnIndex: number;
  cards: CardNode[];
  allCards: Record<string, CardNode>;
  parentCard: CardNode | null;
  activeCardId: string;
  activeLineage: string[];
  activeDescendantsSet: Set<string>;
  editingCardId: string | null;
  draftState: CardDraft | null;
  documentMode: DocumentMode;
  colShift: number;
  numbering: Record<string, string>;
  childCounts: Record<string, number>;
  searchTerms?: string[];
  onSelectCard: (id: string) => void;
  onStartEditing: (id: string) => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: DraftPatch) => void;
  onAddChild: (parentCardId: string) => void;
  onAddSibling: (belowCardId: string) => void;
  onDeleteCard: (id: string) => void;
  onMoveCardOrder: (id: string, direction: 'up' | 'down') => void;
  onFollowLink: (id: string) => void;
  onOpenDecompose: (card: CardNode) => void;
  onReleaseClaim?: (cardId: string) => void;
  onCardHeightChange?: (id: string, height: number) => void;
  readOnly?: boolean;
}

export const Column: React.FC<ColumnProps> = ({
  columnIndex,
  cards,
  allCards,
  parentCard,
  activeCardId,
  activeLineage,
  activeDescendantsSet,
  editingCardId,
  draftState,
  documentMode,
  colShift,
  numbering,
  childCounts,
  searchTerms,
  onSelectCard,
  onStartEditing,
  onCommitEditing,
  onCancelEditing,
  onUpdateDraft,
  onAddChild,
  onAddSibling,
  onDeleteCard,
  onMoveCardOrder,
  onFollowLink,
  onOpenDecompose,
  onReleaseClaim,
  onCardHeightChange,
  readOnly = false,
}) => (
  <div
    data-column-index={columnIndex}
    className="relative flex w-[360px] shrink-0 flex-col px-3 transition-[padding-top] duration-200 ease-out xl:w-[400px]"
    style={{ paddingTop: `${Math.max(0, colShift)}px` }}
  >
    {cards.length === 0 ? (
      readOnly ? null : (
        <button
          type="button"
          onClick={() => onAddChild(parentCard ? parentCard.id : DOC_ROOT_ID)}
          className="flex w-full items-center gap-1.5 rounded-lg border border-dashed bg-card/40 p-3.5 text-left text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground cursor-pointer"
        >
          <Plus className="size-3.5" />
          {parentCard && parentCard.id !== DOC_ROOT_ID ? `Add a sub-card to “${parentCard.title}”` : 'Add the first card'}
        </button>
      )
    ) : (
      cards.map((card, idx) => {
        const isDocRoot = card.id === DOC_ROOT_ID;
        const isActive = card.id === activeCardId;
        const isAncestor = isDocRoot ? activeCardId !== DOC_ROOT_ID : activeLineage.includes(card.id) && !isActive;
        const isEditing = card.id === editingCardId;
        return (
          <CardItem
            key={card.id}
            card={card}
            allCards={allCards}
            isDocRoot={isDocRoot}
            hierarchicalNumber={isDocRoot ? undefined : numbering[card.id]}
            isActive={isActive}
            isAncestor={isAncestor}
            isDescendantOfActive={!isDocRoot && activeDescendantsSet.has(card.id)}
            isEditing={isEditing && !readOnly}
            gapAbove={idx === 0 ? 0 : cardGap(cards[idx - 1], card)}
            documentMode={documentMode}
            readOnly={readOnly}
            childCount={childCounts[card.id] ?? 0}
            searchTerms={searchTerms}
            onSelect={() => onSelectCard(card.id)}
            onStartEditing={() => onStartEditing(card.id)}
            onCommitEditing={onCommitEditing}
            onCancelEditing={onCancelEditing}
            onUpdateDraft={onUpdateDraft}
            onAddChild={() => onAddChild(card.id)}
            onAddSibling={() => onAddSibling(card.id)}
            onDelete={() => onDeleteCard(card.id)}
            onMoveOrder={(dir) => onMoveCardOrder(card.id, dir)}
            onFollowLink={onFollowLink}
            onOpenDecompose={() => onOpenDecompose(card)}
            onReleaseClaim={onReleaseClaim ? () => onReleaseClaim(card.id) : undefined}
            draftState={isEditing ? draftState : null}
            onHeightChange={onCardHeightChange}
          />
        );
      })
    )}
  </div>
);
