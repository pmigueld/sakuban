import { describe, it, expect } from 'vitest';
import {
  getActiveLineage,
  getSiblings,
  getChildren,
  getRootCards,
  deleteCardFromContext,
  WorkspaceContext,
} from '../../machines/workspaceMachine';
import { CardNode } from '../../types';

describe('Hierarchy & Navigation Tree Algorithms', () => {
  const tree: Record<string, CardNode> = {
    r1: { id: 'r1', title: 'Root 1', body: '', status: 'draft', parentId: null, order: 0, links: [] },
    r2: { id: 'r2', title: 'Root 2', body: '', status: 'draft', parentId: null, order: 1, links: [] },
    c1_1: { id: 'c1_1', title: 'Child 1.1', body: '', status: 'draft', parentId: 'r1', order: 0, links: [] },
    c1_2: { id: 'c1_2', title: 'Child 1.2', body: '', status: 'draft', parentId: 'r1', order: 1, links: [] },
    gc1_1_1: { id: 'gc1_1_1', title: 'Grandchild 1.1.1', body: '', status: 'draft', parentId: 'c1_1', order: 0, links: [] },
    gc1_1_2: { id: 'gc1_1_2', title: 'Grandchild 1.1.2', body: '', status: 'draft', parentId: 'c1_1', order: 1, links: [] },
    ggc1: { id: 'ggc1', title: 'Great-Grandchild', body: '', status: 'draft', parentId: 'gc1_1_1', order: 0, links: [] },
  };

  describe('getActiveLineage', () => {
    it('returns single element array for a Root Level 1 card', () => {
      expect(getActiveLineage('r1', tree)).toEqual(['r1']);
      expect(getActiveLineage('r2', tree)).toEqual(['r2']);
    });

    it('returns full ancestor chain from root to leaf', () => {
      expect(getActiveLineage('ggc1', tree)).toEqual(['r1', 'c1_1', 'gc1_1_1', 'ggc1']);
      expect(getActiveLineage('gc1_1_2', tree)).toEqual(['r1', 'c1_1', 'gc1_1_2']);
    });

    it('safely handles non-existent or cycle nodes without infinite looping', () => {
      expect(getActiveLineage('unknown-id', tree)).toEqual([]);

      // Cyclical test
      const cycleTree: Record<string, CardNode> = {
        a: { id: 'a', title: 'A', body: '', status: 'draft', parentId: 'b', order: 0, links: [] },
        b: { id: 'b', title: 'B', body: '', status: 'draft', parentId: 'a', order: 0, links: [] },
      };
      const result = getActiveLineage('a', cycleTree);
      expect(result.length).toBeLessThanOrEqual(2);
    });
  });

  describe('getSiblings', () => {
    it('retrieves and sorts siblings for root cards', () => {
      const siblings = getSiblings('r1', tree);
      expect(siblings.map((s) => s.id)).toEqual(['r1', 'r2']);
    });

    it('retrieves and sorts siblings for child nodes', () => {
      const siblings = getSiblings('c1_1', tree);
      expect(siblings.map((s) => s.id)).toEqual(['c1_1', 'c1_2']);
    });
  });

  describe('getChildren', () => {
    it('returns ordered children of target card', () => {
      const children = getChildren('c1_1', tree);
      expect(children.map((c) => c.id)).toEqual(['gc1_1_1', 'gc1_1_2']);
    });

    it('returns empty array when target card has no children', () => {
      expect(getChildren('ggc1', tree)).toEqual([]);
    });
  });

  describe('getRootCards', () => {
    it('returns all Column 1 root cards in order', () => {
      const roots = getRootCards(tree);
      expect(roots.map((r) => r.id)).toEqual(['r1', 'r2']);
    });
  });

  describe('deleteCardFromContext', () => {
    it('cascades deletion down the entire subtree while keeping other branches intact', () => {
      const context: WorkspaceContext = {
        doc: {
          title: 'Tree',
          mode: 'plain',
          cards: { ...tree },
        },
        activeCardId: 'c1_1',
        editingDraft: null,
        linkSearchQuery: '',
        inspectingTab: 'xml',
        inspectingScope: 'active',
        lastSavedAt: null,
        past: [],
        future: [],
        draftBase: null,
        focusBranch: false,
      };

      const result = deleteCardFromContext(context, 'c1_1');
      const remaining = result.doc?.cards || {};
      // c1_1, gc1_1_1, gc1_1_2, ggc1 should all be removed
      expect(remaining['c1_1']).toBeUndefined();
      expect(remaining['gc1_1_1']).toBeUndefined();
      expect(remaining['gc1_1_2']).toBeUndefined();
      expect(remaining['ggc1']).toBeUndefined();

      // r1, r2, c1_2 remain
      expect(remaining['r1']).toBeDefined();
      expect(remaining['r2']).toBeDefined();
      expect(remaining['c1_2']).toBeDefined();
    });
  });
});
