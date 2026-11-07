import { useMemo } from 'react';
import { CardNode, DOC_ROOT_ID } from '../../../types';
import { getChildren, getRootCards } from '../../../machines/workspaceMachine';

export interface PreparedColumn {
  columnIndex: number;
  columnTitle: string;
  parentCard: CardNode | null;
  cards: CardNode[];
  localPositions: Record<string, { top: number; bottom: number; center: number }>;
  totalHeight: number;
  rawShift: number;
  colShift: number;
}

/** Vertical gap between cards in a column: tight within a sibling group, wider between groups. */
export const CARD_GAP = 8;
export const GROUP_GAP = 24;

export function cardGap(prev: CardNode, next: CardNode): number {
  return prev.parentId === next.parentId ? CARD_GAP : GROUP_GAP;
}

export function useCanvasLayout(params: {
  documentTitle?: string;
  documentBrief?: string;
  cards: Record<string, CardNode>;
  activeCardId: string;
  activeLineage: string[];
  cardHeights: Record<string, number>;
  depthMap: Record<string, number>;
  maxTreeDepth: number;
}): PreparedColumn[] {
  const {
    documentTitle = 'Untitled Document',
    documentBrief = '',
    cards,
    activeCardId,
    activeLineage,
    cardHeights,
    depthMap,
    maxTreeDepth,
  } = params;

  return useMemo(() => {
    const getCardH = (id: string) => cardHeights[id] || 110;

    const getLocalPositions = (cardsList: CardNode[]) => {
      const positions: Record<string, { top: number; bottom: number; center: number }> = {};
      let currentTop = 0;
      for (let idx = 0; idx < cardsList.length; idx++) {
        const c = cardsList[idx];
        if (idx > 0) currentTop += cardGap(cardsList[idx - 1], c);
        const h = getCardH(c.id);
        positions[c.id] = { top: currentTop, bottom: currentTop + h, center: currentTop + h / 2 };
        currentTop += h;
      }
      const totalHeight = cardsList.length > 0 ? currentTop : 80;
      return { positions, totalHeight };
    };

    const docRootCard: CardNode = {
      id: DOC_ROOT_ID,
      title: documentTitle,
      body: documentBrief,
      status: 'ready',
      parentId: null,
      order: 0,
      links: [],
    };

    const docRootPos = getLocalPositions([docRootCard]);
    const preparedCols: PreparedColumn[] = [
      {
        columnIndex: 0,
        columnTitle: 'Document Root',
        parentCard: null,
        cards: [docRootCard],
        localPositions: docRootPos.positions,
        totalHeight: docRootPos.totalHeight,
        rawShift: 0,
        colShift: 0,
      },
    ];

    const rootCards = getRootCards(cards);
    const rootPos = getLocalPositions(rootCards);
    const docRootCenter = docRootPos.positions[DOC_ROOT_ID]?.center ?? docRootPos.totalHeight / 2;
    const col1RawShift = docRootCenter - rootPos.totalHeight / 2;

    preparedCols.push({
      columnIndex: 1,
      columnTitle: 'Root Specifications',
      parentCard: docRootCard,
      cards: rootCards,
      localPositions: rootPos.positions,
      totalHeight: rootPos.totalHeight,
      rawShift: col1RawShift,
      colShift: 0,
    });

    // Full Tree View (Show All Cards is always active)
    const numLevels = Math.max(1, maxTreeDepth);

    for (let depth = 1; depth <= numLevels; depth++) {
      const prevCol = preparedCols[depth];
      const prevCards = prevCol.cards;

      const colCards: CardNode[] = [];
      for (const p of prevCards) {
        const children = getChildren(p.id, cards);
        colCards.push(...children);
      }

      const colPos = getLocalPositions(colCards);

      const activeParentId = activeLineage[depth - 1] || null;
      const activeParent = activeParentId ? cards[activeParentId] || null : null;

      let rawShift = prevCol.rawShift;

      if (activeParentId && prevCol.localPositions[activeParentId]) {
        const parentGlobalCenter =
          prevCol.rawShift + prevCol.localPositions[activeParentId].center;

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
        columnIndex: depth + 1,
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

    if (activeCardId !== DOC_ROOT_ID) {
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
          columnIndex: maxTreeDepth + 2,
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
  }, [
    documentTitle,
    documentBrief,
    cards,
    activeCardId,
    activeLineage,
    cardHeights,
    depthMap,
    maxTreeDepth,
  ]);
}
