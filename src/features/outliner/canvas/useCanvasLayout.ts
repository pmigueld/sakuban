import { useMemo } from 'react';
import { CardNode } from '../../../types';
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

export function useCanvasLayout(params: {
  cards: Record<string, CardNode>;
  activeCardId: string;
  activeLineage: string[];
  showAllCards: boolean;
  cardHeights: Record<string, number>;
  depthMap: Record<string, number>;
  maxTreeDepth: number;
}): PreparedColumn[] {
  const {
    cards,
    activeCardId,
    activeLineage,
    showAllCards,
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

    const preparedCols: PreparedColumn[] = [];

    if (!showAllCards) {
      // 1. FOCUSED BRANCH MODE:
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

      for (let i = 0; i < activeLineage.length; i++) {
        const parentId = activeLineage[i];
        const parent = cards[parentId];
        if (!parent) break;

        const children = getChildren(parentId, cards);
        const childPos = getLocalPositions(children);

        const prevCol = preparedCols[i];
        const parentLocalPos = prevCol.localPositions[parentId];
        const parentGlobalCenter = parentLocalPos
          ? prevCol.rawShift + parentLocalPos.center
          : prevCol.rawShift + prevCol.totalHeight / 2;

        const colLocalCenter = childPos.totalHeight / 2;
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

      for (let depth = 1; depth <= numLevels; depth++) {
        const prevCol = preparedCols[depth - 1];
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
}
