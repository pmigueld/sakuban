import React from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode, ActiveHighlightStyle, DOC_ROOT_ID } from '../../../types';
import { CardItem } from '../card';
import { ColumnHeader } from './ColumnHeader';
import { Plus, FolderTree } from 'lucide-react';

export interface ColumnProps {
  columnIndex: number;
  columnTitle: string;
  cards: CardNode[];
  allCards: Record<string, CardNode>;
  parentCard: CardNode | null;
  activeCardId: string;
  activeLineage: string[];
  activeDescendantsSet: Set<string>;
  editingCardId: string | null;
  draftState: {
    title: string;
    body: string;
    status: CardStatus;
    role?: CardRole;
  } | null;
  documentMode: DocumentMode;
  colShift: number;
  backlinksMap: Record<string, string[]>;
  onSelectCard: (id: string) => void;
  onStartEditing: (id: string) => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: { title?: string; body?: string; status?: CardStatus; role?: CardRole }) => void;
  onAddChild: (parentCardId: string) => void;
  onAddSibling: (belowCardId: string) => void;
  onDeleteCard: (id: string) => void;
  onMoveCardOrder: (id: string, direction: 'up' | 'down') => void;
  onFollowLink: (id: string) => void;
  onOpenDecompose: (card: CardNode) => void;
  onAddRootCard?: () => void;
  onCardHeightChange?: (id: string, height: number) => void;
  activeHighlightStyle?: ActiveHighlightStyle;
  readOnly?: boolean;
}

export const Column: React.FC<ColumnProps> = ({
  columnIndex,
  columnTitle,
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
  backlinksMap,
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
  onAddRootCard,
  onCardHeightChange,
  activeHighlightStyle = 'blue',
  readOnly = false,
}) => {
  const isPlainMode = documentMode === 'plain';

  // Helper to compute hierarchical numbering (e.g., "1.2" or "2.1.3")
  const getHierarchicalNumber = (card: CardNode): string => {
    const numSegments: number[] = [];
    let curr: CardNode | null = card;
    const visited = new Set<string>();
    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      const parentSiblings = Object.values(allCards)
        .filter((c) => c.parentId === curr?.parentId)
        .sort((a, b) => a.order - b.order);
      const rank = parentSiblings.findIndex((s) => s.id === curr?.id);
      numSegments.unshift(rank >= 0 ? rank + 1 : 1);
      curr = curr.parentId ? allCards[curr.parentId] || null : null;
    }
    return numSegments.join('.');
  };

  return (
    <div
      data-column-index={columnIndex}
      className={`miller-column relative flex flex-col w-[320px] md:w-[360px] shrink-0 bg-transparent border-0 -ml-[1px] first:ml-0 transition-[padding-top] duration-250 ease-out ${
        readOnly ? 'select-text cursor-text' : 'select-none'
      }`}
      style={{
        paddingTop: `${Math.max(0, colShift)}px`,
      }}
    >
      {/* Column Header: Shown in Agentic Architecture mode when not in Read-Only mode */}
      {!isPlainMode && !readOnly && (
        <ColumnHeader
          columnIndex={columnIndex}
          columnTitle={columnTitle}
          parentCard={parentCard}
          onAddChild={onAddChild}
          onAddRootCard={onAddRootCard}
        />
      )}

      {/* Cards stack vertically with physical paper crease & 1px snap */}
      <div className="column-cards-container flex flex-col w-full">
        {cards.length === 0 ? (
          readOnly ? null : (
            <div className="w-full">
              {isPlainMode ? (
                <button
                  type="button"
                  onClick={() => (parentCard ? onAddChild(parentCard.id) : onAddRootCard?.())}
                  className="skeuo-empty-slot w-full text-left text-xs text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-200 italic transition-all flex items-center gap-1.5 p-3.5 border border-dashed border-stone-400/60 dark:border-zinc-700/80 hover:border-amber-500/80 rounded-[4px] bg-white/45 dark:bg-zinc-900/40 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>
                    {parentCard ? `Add child card to "${parentCard.title}"...` : 'Add root card...'}
                  </span>
                </button>
              ) : (
                <div className="skeuo-empty-slot flex flex-col items-center justify-center h-40 text-center p-4 rounded-[4px] border border-dashed border-stone-400/60 dark:border-zinc-700/80 bg-white/45 dark:bg-zinc-900/40">
                  <FolderTree className="w-5 h-5 text-stone-400 dark:text-zinc-500 mb-1.5" />
                  <p className="text-xs font-semibold text-stone-700 dark:text-zinc-300 mb-0.5">
                    {parentCard ? 'No children for this branch' : 'No cards in this column'}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-500 mb-2.5">
                    {parentCard
                      ? `Add a sub-card under "${parentCard.title}"`
                      : 'Create your first index card to begin structuring'}
                  </p>
                  <button
                    type="button"
                    onClick={() => (parentCard ? onAddChild(parentCard.id) : onAddRootCard?.())}
                    className="skeuo-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-zinc-200 bg-white dark:bg-zinc-800 border border-stone-300 dark:border-zinc-700 rounded-[4px] hover:border-amber-500 transition-all cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Create Child Card</span>
                  </button>
                </div>
              )}
            </div>
          )
        ) : (
          cards.map((card, idx) => {
            const isDocRoot = card.id === DOC_ROOT_ID;
            const isActive = card.id === activeCardId;
            const isAncestor = isDocRoot
              ? activeCardId !== DOC_ROOT_ID
              : activeLineage.includes(card.id) && !isActive;
            const isDescendant = !isDocRoot && activeDescendantsSet.has(card.id);
            const isEditing = card.id === editingCardId;
            const hierNumber = isDocRoot ? 'DOC' : getHierarchicalNumber(card);
            const childCards = isDocRoot
              ? Object.values(allCards).filter((c) => c.parentId === null)
              : Object.values(allCards).filter((c) => c.parentId === card.id);
            const backlinks = isDocRoot ? [] : backlinksMap[card.id] || [];

            const isGroupFirst = idx === 0 || cards[idx - 1].parentId !== card.parentId;
            const isGroupLast =
              idx === cards.length - 1 || cards[idx + 1].parentId !== card.parentId;

            return (
              <CardItem
                key={card.id}
                card={card}
                allCards={allCards}
                isDocRoot={isDocRoot}
                hierarchicalNumber={hierNumber}
                isActive={isActive}
                isAncestor={isAncestor}
                isDescendantOfActive={isDescendant}
                isEditing={isEditing && !readOnly}
                isFirst={idx === 0}
                isLast={idx === cards.length - 1}
                isGroupFirst={isGroupFirst}
                isGroupLast={isGroupLast}
                documentMode={documentMode}
                readOnly={readOnly}
                backlinks={backlinks}
                childCount={childCards.length}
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
                draftState={isEditing ? draftState : null}
                onHeightChange={onCardHeightChange}
                activeHighlightStyle={activeHighlightStyle}
              />
            );
          })
        )}
      </div>
    </div>
  );
};
