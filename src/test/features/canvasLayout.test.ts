import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCanvasLayout } from '../../features/outliner/canvas/useCanvasLayout';
import { CardNode } from '../../types';

describe('useCanvasLayout Feature', () => {
  const cards: Record<string, CardNode> = {
    root1: {
      id: 'root1',
      title: 'Root 1',
      body: 'Root description',
      status: 'ready',
      parentId: null,
      order: 0,
      links: [],
    },
    root2: {
      id: 'root2',
      title: 'Root 2',
      body: 'Second root',
      status: 'draft',
      parentId: null,
      order: 1,
      links: [],
    },
    child1: {
      id: 'child1',
      title: 'Child 1',
      body: 'Child of root1',
      status: 'in-progress',
      parentId: 'root1',
      order: 0,
      links: [],
    },
  };

  it('computes columns correctly in focused branch mode', () => {
    const { result } = renderHook(() =>
      useCanvasLayout({
        cards,
        activeCardId: 'child1',
        activeLineage: ['root1', 'child1'],
        showAllCards: false,
        cardHeights: { root1: 100, root2: 100, child1: 100 },
        depthMap: { root1: 0, root2: 0, child1: 1 },
        maxTreeDepth: 1,
      })
    );

    const columns = result.current;
    expect(columns.length).toBe(3); // Column 0 (roots), Column 1 (sub of root1), Column 2 (sub of child1)
    expect(columns[0].cards.map((c) => c.id)).toEqual(['root1', 'root2']);
    expect(columns[1].cards.map((c) => c.id)).toEqual(['child1']);
    expect(columns[0].columnIndex).toBe(0);
    expect(columns[1].columnIndex).toBe(1);
    expect(columns[0].colShift).toBeGreaterThanOrEqual(0);
  });

  it('computes columns correctly in showAllCards mode', () => {
    const { result } = renderHook(() =>
      useCanvasLayout({
        cards,
        activeCardId: 'root1',
        activeLineage: ['root1'],
        showAllCards: true,
        cardHeights: { root1: 100, root2: 100, child1: 100 },
        depthMap: { root1: 0, root2: 0, child1: 1 },
        maxTreeDepth: 1,
      })
    );

    const columns = result.current;
    expect(columns.length).toBeGreaterThanOrEqual(2);
    expect(columns[0].cards.length).toBe(2); // root1 and root2
    expect(columns[1].cards.length).toBe(1); // child1
  });
});
