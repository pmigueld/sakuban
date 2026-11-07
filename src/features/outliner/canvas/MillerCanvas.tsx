import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { CardDraft, CardNode, DraftPatch, DocumentMode, DOC_ROOT_ID } from '../../../types';
import { Column } from '../column';
import { getActiveLineage } from '../../../machines/workspaceMachine';
import { useCanvasPanning } from './useCanvasPanning';
import { useCanvasLayout } from './useCanvasLayout';
import { CanvasCommand, useCanvasKeyboard } from './useCanvasKeyboard';
import { CanvasActionsContext } from './canvasActions';

export interface MillerCanvasProps {
  documentTitle?: string;
  cards: Record<string, CardNode>;
  activeCardId: string;
  editingCardId: string | null;
  draftState: CardDraft | null;
  documentMode: DocumentMode;
  onSelectCard: (id: string) => void;
  onStartEditing: (id?: string) => void;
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
  documentBrief?: string;
  onOpenInspectSlice?: (scope?: 'active' | 'all') => void;
  onNavUp: () => void;
  onNavDown: () => void;
  onNavLeft: () => void;
  onNavRight: () => void;
  readOnly?: boolean;
  onCommand?: (command: CanvasCommand) => void;
  /** Split the card being edited at this offset in its body. */
  onSplitCard?: (offset: number) => void;
  /** Branch focus: only the active card's lineage and descendants are shown. */
  focusBranch?: boolean;
  agentSessions?: Record<string, { status: string; branch: string }>;
  onOpenAgent?: (cardId: string) => void;
  /** Terms to highlight on cards (from the search panel). */
  searchTerms?: string[];
}

export const MillerCanvas: React.FC<MillerCanvasProps> = ({
  documentTitle = 'Untitled Document',
  cards,
  activeCardId,
  editingCardId,
  draftState,
  documentMode,
  readOnly = false,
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
  documentBrief,
  onOpenInspectSlice,
  onNavUp,
  onNavDown,
  onNavLeft,
  onNavRight,
  onCommand,
  onSplitCard,
  focusBranch = false,
  agentSessions,
  onOpenAgent,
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

  // Hierarchical numbers ("1.2.3") and child counts, computed once per document change.
  const { numbering, childCounts } = useMemo(() => {
    const byParent = new Map<string | null, CardNode[]>();
    for (const c of Object.values(cards)) {
      const key = c.parentId && cards[c.parentId] ? c.parentId : null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(c);
    }
    const numbering: Record<string, string> = {};
    const childCounts: Record<string, number> = { [DOC_ROOT_ID]: byParent.get(null)?.length ?? 0 };
    const walk = (parentId: string | null, prefix: string) => {
      const kids = (byParent.get(parentId) ?? []).sort((a, b) => a.order - b.order);
      kids.forEach((c, i) => {
        numbering[c.id] = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
        childCounts[c.id] = byParent.get(c.id)?.length ?? 0;
        walk(c.id, numbering[c.id]);
      });
    };
    walk(null, '');
    return { numbering, childCounts };
  }, [cards]);

  // Branch focus hides everything outside the active card's lineage and subtree.
  const layoutCards = useMemo(() => {
    if (!focusBranch || activeCardId === DOC_ROOT_ID || !cards[activeCardId]) return cards;
    const visible = new Set([...activeLineage, ...activeDescendantsSet]);
    return Object.fromEntries(Object.entries(cards).filter(([id]) => visible.has(id)));
  }, [focusBranch, activeCardId, cards, activeLineage, activeDescendantsSet]);
  const layoutDepth = useMemo(
    () => Math.max(0, ...Object.keys(layoutCards).map((id) => depthMap[id] ?? 0)),
    [layoutCards, depthMap]
  );

  // 2D Canvas Layout Engine
  const columnsData = useCanvasLayout({
    documentTitle,
    documentBrief,
    cards: layoutCards,
    activeCardId,
    activeLineage,
    cardHeights,
    depthMap,
    maxTreeDepth: layoutDepth,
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
    onCommand,
  });

  // Canvas Panning
  const { isPanning, isSpacePressed, isDraggingRef, handlePointerDown } =
    useCanvasPanning(containerRef, readOnly);

  // Where the selected card sits in the tree: re-center when it moves (indent, outdent, undo,
  // branch focus) as well as when the selection changes.
  const activePlacement = `${activeLineage.join('/')}#${cards[activeCardId]?.order ?? ''}#${focusBranch}`;

  // Keep the selected card centered. Columns re-align (200 ms transition) after a selection
  // changes, so center once immediately and again when the layout has settled. Long jumps are
  // instant: a long smooth scroll would be interrupted by the re-alignment.
  useEffect(() => {
    if (isDraggingRef.current || readOnly) return;
    const center = () => {
      const activeEl = document.getElementById(`card-node-${activeCardId}`);
      const container = containerRef.current;
      if (!activeEl || !container) return;
      const a = activeEl.getBoundingClientRect();
      const c = container.getBoundingClientRect();
      const deltaX = a.left + a.width / 2 - (c.left + c.width / 2);
      // Tall cards align to the top instead of hiding their beginning.
      const deltaY = a.height > c.height * 0.8 ? a.top - c.top - 24 : a.top + a.height / 2 - (c.top + c.height / 2);
      if (Math.abs(deltaX) < 20 && Math.abs(deltaY) < 20) return;
      const far = Math.abs(deltaX) > c.width * 1.5 || Math.abs(deltaY) > c.height * 1.5;
      container.scrollBy({ left: deltaX, top: deltaY, behavior: far ? 'auto' : 'smooth' });
    };
    const raf = requestAnimationFrame(center);
    const settle = setTimeout(center, 260);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
    };
  }, [activeCardId, activePlacement, isDraggingRef, readOnly]);

  const canvasActions = useMemo(
    () => ({ splitCard: onSplitCard, agentSessions, openAgent: onOpenAgent }),
    [onSplitCard, agentSessions, onOpenAgent]
  );

  return (
    <CanvasActionsContext.Provider value={canvasActions}>
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      className={`thin-scrollbar relative flex h-full w-full flex-1 overflow-auto bg-canvas focus:outline-none ${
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
        className={`relative m-auto flex min-h-max min-w-max items-center justify-center p-16 lg:p-24 ${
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
              numbering={numbering}
              childCounts={childCounts}
              searchTerms={searchTerms}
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
              onReleaseClaim={onReleaseClaim}
              onCardHeightChange={handleCardHeightChange}
            />
          ))}
        </div>
      </div>
    </div>
    </CanvasActionsContext.Provider>
  );
};
