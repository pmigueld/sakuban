import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { CardNode, CardRole, CardStatus, DocumentMode, ActiveHighlightStyle, DOC_ROOT_ID } from '../../../types';
import { Column } from '../column';
import { getActiveLineage } from '../../../machines/workspaceMachine';
import { useCanvasPanning } from './useCanvasPanning';
import { useCanvasLayout } from './useCanvasLayout';
import { useCanvasKeyboard } from './useCanvasKeyboard';

export interface MillerCanvasProps {
  documentTitle?: string;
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
  activeHighlightStyle?: ActiveHighlightStyle;
  readOnly?: boolean;
}

export const MillerCanvas: React.FC<MillerCanvasProps> = ({
  documentTitle = 'Untitled Document',
  cards,
  activeCardId,
  editingCardId,
  draftState,
  documentMode,
  activeHighlightStyle = 'blue',
  readOnly = false,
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
    if (activeCardId === DOC_ROOT_ID) {
      return new Set<string>(Object.keys(cards));
    }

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

  // 2D Canvas Layout Engine (Full Tree View)
  const columnsData = useCanvasLayout({
    documentTitle,
    cards,
    activeCardId,
    activeLineage,
    cardHeights,
    depthMap,
    maxTreeDepth,
  });

  // Global keyboard navigation
  useCanvasKeyboard({
    readOnly,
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
  });

  // Canvas Panning
  const { isPanning, isSpacePressed, isDraggingRef, handlePointerDown } =
    useCanvasPanning(containerRef, readOnly);

  // Smooth auto-centering: keep active card centered in the middle of the large canvas
  useEffect(() => {
    if (isDraggingRef.current || readOnly) return;

    const activeEl = document.getElementById(`card-node-${activeCardId}`);
    const container = containerRef.current;
    if (!activeEl || !container) return;

    const raf = requestAnimationFrame(() => {
      const activeRect = activeEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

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
  }, [activeCardId, isDraggingRef, readOnly]);

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      className={`relative flex-1 w-full h-full overflow-auto bg-transparent custom-horizontal-scroll focus:outline-none flex ${
        isPanning
          ? 'cursor-grabbing select-none'
          : isSpacePressed
          ? 'cursor-grab select-none'
          : readOnly
          ? 'cursor-text select-text'
          : 'cursor-default'
      }`}
      tabIndex={0}
    >
      <div
        ref={canvasContentRef}
        className={`m-auto min-w-max min-h-max p-12 md:p-20 lg:p-28 flex items-center justify-center relative ${
          isPanning
            ? 'cursor-grabbing select-none'
            : isSpacePressed
            ? 'cursor-grab select-none'
            : readOnly
            ? 'cursor-text select-text'
            : 'cursor-grab select-none'
        }`}
      >
        <div
          className={`relative flex items-start ${
            readOnly ? 'cursor-text select-text' : 'select-none cursor-default'
          }`}
        >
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
              readOnly={readOnly}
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
              onAddRootCard={col.columnIndex === 1 ? () => onAddChild(DOC_ROOT_ID) : undefined}
              onCardHeightChange={handleCardHeightChange}
              activeHighlightStyle={activeHighlightStyle}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
