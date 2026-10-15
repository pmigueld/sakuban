import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode } from '../types';
import { Column } from './Column';
import { getActiveLineage, getChildren, getRootCards } from '../machines/workspaceMachine';

interface MillerCanvasProps {
  cards: Record<string, CardNode>;
  activeCardId: string;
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
  backlinksMap: Record<string, string[]>;
  onSelectCard: (id: string) => void;
  onStartEditing: (id?: string) => void;
  onCommitEditing: () => void;
  onCancelEditing: () => void;
  onUpdateDraft: (updates: { title?: string; body?: string; status?: CardStatus; role?: CardRole }) => void;
  onAddChild: (parentCardId: string) => void;
  onAddSibling: (belowCardId: string) => void;
  onDeleteCard: (id: string) => void;
  onMoveCardOrder: (id: string, direction: 'up' | 'down') => void;
  onFollowLink: (id: string) => void;
  onOpenDecompose: (card: CardNode) => void;
  onOpenInspectSlice?: (scope?: 'active' | 'all') => void;
  onNavUp: () => void;
  onNavDown: () => void;
  onNavLeft: () => void;
  onNavRight: () => void;
}

export const MillerCanvas: React.FC<MillerCanvasProps> = ({
  cards,
  activeCardId,
  editingCardId,
  draftState,
  documentMode,
  zenMode = true,
  showAllCards = false,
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
  onOpenInspectSlice,
  onNavUp,
  onNavDown,
  onNavLeft,
  onNavRight,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasContentRef = useRef<HTMLDivElement>(null);

  // Track dynamically measured card heights to ensure pixel-perfect vertical alignment
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});

  const handleCardHeightChange = useCallback((id: string, height: number) => {
    setCardHeights((prev) => {
      if (prev[id] === height) return prev;
      return { ...prev, [id]: height };
    });
  }, []);

  // Calculate lineage: [rootId, ..., activeCardId]
  const activeLineage = useMemo(() => {
    return getActiveLineage(activeCardId, cards);
  }, [activeCardId, cards]);

  // Compute depth for all cards
  const depthMap = useMemo(() => {
    const depths: Record<string, number> = {};
    const getDepth = (id: string, visited = new Set<string>()): number => {
      if (depths[id] !== undefined) return depths[id];
      if (visited.has(id)) return 0;
      visited.add(id);

      const card = cards[id];
      if (!card || !card.parentId || !cards[card.parentId]) {
        depths[id] = 0;
        return 0;
      }
      depths[id] = getDepth(card.parentId, visited) + 1;
      return depths[id];
    };

    Object.keys(cards).forEach((id) => getDepth(id));
    return depths;
  }, [cards]);

  const maxTreeDepth = useMemo(() => {
    let m = 0;
    Object.values(depthMap).forEach((d) => {
      if (d > m) m = d;
    });
    return m;
  }, [depthMap]);

  // Track descendants of active card so focused child cards can be visually styled with accent
  const activeDescendantsSet = useMemo(() => {
    const set = new Set<string>();
    const queue = [activeCardId];
    while (queue.length > 0) {
      const currId = queue.shift()!;
      for (const c of Object.values(cards)) {
        if (c.parentId === currId && !set.has(c.id)) {
          set.add(c.id);
          queue.push(c.id);
        }
      }
    }
    return set;
  }, [activeCardId, cards]);

  // 2D Canvas Layout Engine:
  // Dynamically shifts each column up or down so children are vertically centered on their parent card
  const columnsData = useMemo(() => {
    const getCardH = (id: string) => cardHeights[id] || 110;

    // Helper to calculate local vertical coordinates for a flat column of cards
    const getLocalPositions = (cardsList: CardNode[]) => {
      const positions: Record<string, { top: number; bottom: number; center: number }> = {};
      let currentTop = 0;
      for (let idx = 0; idx < cardsList.length; idx++) {
        const c = cardsList[idx];
        const h = getCardH(c.id);
        const top = currentTop;
        const bottom = top + h;
        const center = top + h / 2;
        positions[c.id] = { top, bottom, center };
        currentTop = bottom - 1; // 1px border snap overlap
      }
      const totalHeight = cardsList.length > 0 ? currentTop + 1 : 80;
      return { positions, totalHeight };
    };

    interface PreparedCol {
      columnIndex: number;
      columnTitle: string;
      parentCard: CardNode | null;
      cards: CardNode[];
      localPositions: Record<string, { top: number; bottom: number; center: number }>;
      totalHeight: number;
      rawShift: number;
      colShift: number;
    }

    const preparedCols: PreparedCol[] = [];

    if (!showAllCards) {
      // 1. FOCUSED BRANCH MODE:
      // Column 0 has root cards
      const rootCards = getRootCards(cards);
      const rootPos = getLocalPositions(rootCards);

      preparedCols.push({
        columnIndex: 0,
        columnTitle: 'Root Specifications',
        parentCard: null,
        cards: rootCards,
        localPositions: rootPos.positions,
        totalHeight: rootPos.totalHeight,
        rawShift: 0,
        colShift: 0,
      });

      // Subsequent columns: each column corresponds to children of the active ancestor in activeLineage
      for (let i = 0; i < activeLineage.length; i++) {
        const parentId = activeLineage[i];
        const parent = cards[parentId];
        if (!parent) break;

        const children = getChildren(parentId, cards);
        const childPos = getLocalPositions(children);

        // Previous column is preparedCols[i]
        const prevCol = preparedCols[i];
        const parentLocalPos = prevCol.localPositions[parentId];
        const parentGlobalCenter = parentLocalPos
          ? prevCol.rawShift + parentLocalPos.center
          : prevCol.rawShift + prevCol.totalHeight / 2;

        const colLocalCenter = childPos.totalHeight / 2;
        // Center the children group on the parent card:
        const rawShift = parentGlobalCenter - colLocalCenter;

        preparedCols.push({
          columnIndex: i + 1,
          columnTitle: `Sub of "${parent.title}"`,
          parentCard: parent,
          cards: children,
          localPositions: childPos.positions,
          totalHeight: childPos.totalHeight,
          rawShift,
          colShift: 0,
        });
      }
    } else {
      // 2. SHOW ALL CARDS MODE:
      const numLevels = Math.max(1, maxTreeDepth);

      // Level 0 (Roots)
      const rootCards = getRootCards(cards);
      const rootPos = getLocalPositions(rootCards);

      preparedCols.push({
        columnIndex: 0,
        columnTitle: 'Root Specifications',
        parentCard: null,
        cards: rootCards,
        localPositions: rootPos.positions,
        totalHeight: rootPos.totalHeight,
        rawShift: 0,
        colShift: 0,
      });

      // Level 1 to numLevels
      for (let depth = 1; depth <= numLevels; depth++) {
        const prevCol = preparedCols[depth - 1];
        const prevCards = prevCol.cards;

        // Group cards at this depth by their parent's order in prevCol
        const colCards: CardNode[] = [];
        for (const p of prevCards) {
          const children = getChildren(p.id, cards);
          colCards.push(...children);
        }

        const colPos = getLocalPositions(colCards);

        // Active parent at depth - 1
        const activeParentId = activeLineage[depth - 1] || null;
        const activeParent = activeParentId ? cards[activeParentId] || null : null;

        let rawShift = prevCol.rawShift;

        if (activeParentId && prevCol.localPositions[activeParentId]) {
          const parentGlobalCenter =
            prevCol.rawShift + prevCol.localPositions[activeParentId].center;

          // Find the slice of children for activeParent in colCards
          const activeChildren = getChildren(activeParentId, cards);
          if (activeChildren.length > 0) {
            const firstChild = activeChildren[0];
            const lastChild = activeChildren[activeChildren.length - 1];
            const top = colPos.positions[firstChild.id]?.top ?? 0;
            const bottom =
              colPos.positions[lastChild.id]?.bottom ?? colPos.totalHeight;
            const groupCenter = (top + bottom) / 2;
            rawShift = parentGlobalCenter - groupCenter;
          } else {
            rawShift = parentGlobalCenter - colPos.totalHeight / 2;
          }
        }

        preparedCols.push({
          columnIndex: depth,
          columnTitle: activeParent
            ? `Level ${depth + 1} (${activeParent.title})`
            : `Level ${depth + 1}`,
          parentCard: activeParent,
          cards: colCards,
          localPositions: colPos.positions,
          totalHeight: colPos.totalHeight,
          rawShift,
          colShift: 0,
        });
      }

      // If active card has children beyond maxTreeDepth, add an extra column
      const activeCardChildren = getChildren(activeCardId, cards);
      const activeDepth = depthMap[activeCardId] ?? 0;
      if (activeCardChildren.length > 0 && activeDepth === maxTreeDepth) {
        const prevCol = preparedCols[preparedCols.length - 1];
        const childPos = getLocalPositions(activeCardChildren);
        const parentGlobalCenter = prevCol.localPositions[activeCardId]
          ? prevCol.rawShift + prevCol.localPositions[activeCardId].center
          : prevCol.rawShift + prevCol.totalHeight / 2;
        const rawShift = parentGlobalCenter - childPos.totalHeight / 2;

        preparedCols.push({
          columnIndex: maxTreeDepth + 1,
          columnTitle: `Sub of "${cards[activeCardId]?.title || 'Active'}"`,
          parentCard: cards[activeCardId] || null,
          cards: activeCardChildren,
          localPositions: childPos.positions,
          totalHeight: childPos.totalHeight,
          rawShift,
          colShift: 0,
        });
      }
    }

    // Normalize column shifts so the highest column starts at 0, while perfectly preserving relative vertical offsets
    let minShift = Infinity;
    for (const c of preparedCols) {
      if (c.rawShift < minShift) {
        minShift = c.rawShift;
      }
    }
    if (!Number.isFinite(minShift)) minShift = 0;

    for (const c of preparedCols) {
      c.colShift = Math.max(0, Math.round(c.rawShift - minShift));
    }

    return preparedCols;
  }, [cards, activeCardId, activeLineage, showAllCards, cardHeights, depthMap, maxTreeDepth]);

  // Global keyboard navigation when NOT editing text
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (editingCardId) return;

      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      // Mod+Enter -> Add Sibling below active card
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onAddSibling(activeCardId);
        return;
      }

      // Mod+A -> Select All (Open Context Slice for Entire Document)
      if ((e.key === 'a' || e.key === 'A') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenInspectSlice?.('all');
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

      // Delete or Backspace -> Delete active card when not editing text
      if (
        (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) &&
        activeCardId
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
    editingCardId,
    activeCardId,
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

  // Smooth auto-centering: keep active card centered in the middle of the large canvas
  useEffect(() => {
    const activeEl = document.getElementById(`card-node-${activeCardId}`);
    const container = containerRef.current;
    if (!activeEl || !container) return;

    const raf = requestAnimationFrame(() => {
      const activeRect = activeEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

      // Desired position: active card centered in the viewport
      const deltaX =
        activeRect.left + activeRect.width / 2 - (containerRect.left + containerRect.width / 2);
      const deltaY =
        activeRect.top + activeRect.height / 2 - (containerRect.top + containerRect.height / 2);

      if (Math.abs(deltaX) > 20 || Math.abs(deltaY) > 20) {
        container.scrollBy({
          left: deltaX,
          top: deltaY,
          behavior: 'smooth',
        });
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [activeCardId]);

  return (
    <div
      ref={containerRef}
      className="relative flex-1 w-full h-full overflow-auto bg-transparent custom-horizontal-scroll focus:outline-none flex"
      tabIndex={0}
    >
      {/* 
        One Large Centered Canvas:
        - m-auto centers the cards in the middle both vertically and horizontally when within viewport
        - min-w-max min-h-max allows seamless multi-directional scrolling when cards extend past viewport
        - Generous surrounding padding gives breathing room around the card cluster with 0px gaps in between
      */}
      <div
        ref={canvasContentRef}
        className="m-auto min-w-max min-h-max p-12 md:p-20 lg:p-28 flex items-center justify-center relative select-none"
      >
        <div className="relative flex items-start select-none">
          {columnsData.map((col) => (
            <Column
              key={col.columnIndex}
              columnIndex={col.columnIndex}
              columnTitle={col.columnTitle}
              cards={col.cards}
              allCards={cards}
              parentCard={col.parentCard}
              activeCardId={activeCardId}
              activeLineage={activeLineage}
              activeDescendantsSet={activeDescendantsSet}
              editingCardId={editingCardId}
              draftState={draftState}
              documentMode={documentMode}
              zenMode={zenMode}
              showAllCards={showAllCards}
              colShift={col.colShift}
              backlinksMap={backlinksMap}
              onSelectCard={onSelectCard}
              onStartEditing={onStartEditing}
              onCommitEditing={onCommitEditing}
              onCancelEditing={onCancelEditing}
              onUpdateDraft={onUpdateDraft}
              onAddChild={onAddChild}
              onAddSibling={onAddSibling}
              onDeleteCard={onDeleteCard}
              onMoveCardOrder={onMoveCardOrder}
              onFollowLink={onFollowLink}
              onOpenDecompose={onOpenDecompose}
              onAddRootCard={col.columnIndex === 0 ? () => onAddSibling(activeCardId) : undefined}
              onCardHeightChange={handleCardHeightChange}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
