import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCanvasLayout } from '../../features/outliner/canvas/useCanvasLayout';
import { CardNode, DOC_ROOT_ID } from '../../types';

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

  it('computes full-tree columns with Document Root in Column 0 by default', () => {
    const { result } = renderHook(() =>
      useCanvasLayout({
        documentTitle: 'My Blueprint',
        cards,
        activeCardId: 'child1',
        activeLineage: ['root1', 'child1'],
        cardHeights: { [DOC_ROOT_ID]: 100, root1: 100, root2: 100, child1: 100 },
        depthMap: { root1: 0, root2: 0, child1: 1 },
        maxTreeDepth: 1,
      })
    );

    const columns = result.current;
    expect(columns.length).toBeGreaterThanOrEqual(3);
    expect(columns[0].cards.map((c) => c.id)).toEqual([DOC_ROOT_ID]);
    expect(columns[0].cards[0].title).toBe('My Blueprint');
    expect(columns[1].cards.map((c) => c.id)).toEqual(['root1', 'root2']);
    expect(columns[2].cards.map((c) => c.id)).toEqual(['child1']);
    expect(columns[0].columnIndex).toBe(0);
    expect(columns[1].columnIndex).toBe(1);
    expect(columns[0].colShift).toBeGreaterThanOrEqual(0);
  });
});
