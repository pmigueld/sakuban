import React from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode } from '../types';
import { CardItem } from './CardItem';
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
  zenMode?: boolean;
  showAllCards?: boolean;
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
  zenMode = true,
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
}) => {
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
      className="relative flex flex-col w-[320px] md:w-[360px] shrink-0 select-none bg-transparent border-0 -ml-[1px] first:ml-0 transition-[padding-top] duration-250 ease-out"
      style={{
        paddingTop: `${Math.max(0, colShift)}px`,
      }}
    >
      {/* Column Header: Disappears in Zen mode */}
      {!zenMode && (
        <div className="sticky top-0 z-40 flex items-center justify-between px-3.5 py-2 bg-stone-200/90 dark:bg-zinc-900/90 backdrop-blur-xs border-b border-stone-300/80 dark:border-zinc-800/80 shrink-0 miller-column-header shadow-2xs mb-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-xs font-bold text-amber-600 dark:text-amber-400 bg-amber-100/90 dark:bg-amber-950/70 px-1.5 py-0.5 rounded-none">
              Col {columnIndex + 1}
            </span>
            <span className="text-xs font-semibold text-stone-700 dark:text-zinc-300 truncate" title={columnTitle}>
              {columnTitle}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {parentCard ? (
              <button
                type="button"
                onClick={() => onAddChild(parentCard.id)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 dark:text-zinc-400 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-stone-200 dark:hover:bg-zinc-800 px-2 py-0.5 rounded-none transition-colors"
                title="Add child card to active parent"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Card</span>
              </button>
            ) : (
              onAddRootCard && (
                <button
                  type="button"
                  onClick={onAddRootCard}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 dark:text-zinc-400 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-stone-200 dark:hover:bg-zinc-800 px-2 py-0.5 rounded-none transition-colors"
                  title="Add Root card (Column 1)"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Card</span>
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Cards stack vertically flat with seamless 1px border snap */}
      <div className="column-cards-container flex flex-col w-full">
        {cards.length === 0 ? (
          <div className="w-full">
            {zenMode ? (
              <button
                type="button"
                onClick={() => (parentCard ? onAddChild(parentCard.id) : onAddRootCard?.())}
                className="w-full text-left text-xs text-stone-400/90 hover:text-stone-800 dark:text-zinc-500 dark:hover:text-zinc-200 italic transition-colors flex items-center gap-1.5 p-3.5 border border-dashed border-stone-300 dark:border-zinc-800 hover:border-amber-400 rounded-none bg-white/60 dark:bg-zinc-900/40"
              >
                <Plus className="w-3.5 h-3.5 text-amber-500" />
                <span>{parentCard ? `Add child note to "${parentCard.title}"...` : 'Add root note...'}</span>
              </button>
            ) : (
              <div className="flex flex-col items-center justify-center h-40 text-center p-4 rounded-none border border-dashed border-stone-300 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/40">
                <FolderTree className="w-5 h-5 text-stone-400 dark:text-zinc-600 mb-1.5" />
                <p className="text-xs font-semibold text-stone-700 dark:text-zinc-300 mb-0.5">
                  {parentCard ? 'No children for this branch' : 'No cards in this column'}
                </p>
                <p className="text-[11px] text-stone-400 dark:text-zinc-500 mb-2.5">
                  {parentCard
                    ? `Add a sub-card under "${parentCard.title}"`
                    : 'Create your first card to begin structuring'}
                </p>
                <button
                  type="button"
                  onClick={() => (parentCard ? onAddChild(parentCard.id) : onAddRootCard?.())}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-zinc-200 bg-white dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 rounded-none hover:border-amber-400 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-amber-500" />
                  <span>Create Child Card</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          cards.map((card, idx) => {
            const isActive = card.id === activeCardId;
            const isAncestor = activeLineage.includes(card.id) && !isActive;
            const isDescendant = activeDescendantsSet.has(card.id);
            const isEditing = card.id === editingCardId;
            const hierNumber = getHierarchicalNumber(card);
            const childCards = Object.values(allCards).filter((c) => c.parentId === card.id);
            const backlinks = backlinksMap[card.id] || [];

            return (
              <CardItem
                key={card.id}
                card={card}
                allCards={allCards}
                hierarchicalNumber={hierNumber}
                isActive={isActive}
                isAncestor={isAncestor}
                isDescendantOfActive={isDescendant}
                isEditing={isEditing}
                isFirst={idx === 0}
                isLast={idx === cards.length - 1}
                documentMode={documentMode}
                zenMode={zenMode}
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
              />
            );
          })
        )}
      </div>
    </div>
  );
};
