import { describe, it, expect } from 'vitest';
import {
  generateSlug,
  extractLinks,
  computeBacklinks,
  updateLinkedTitles,
  markdownToTree,
  treeToMarkdown,
} from '../../lib/markdownEngine';
import { CardNode, DocumentState } from '../../types';

describe('Markdown Engine Features', () => {
  describe('generateSlug', () => {
    it('creates URL-friendly slugs from arbitrary text', () => {
      const existing = new Set<string>();
      expect(generateSlug('System Architecture & DB', existing)).toBe('system-architecture-db');
    });

    it('deduplicates colliding slugs with an incremental counter', () => {
      const existing = new Set<string>(['auth', 'auth-1']);
      expect(generateSlug('Auth', existing)).toBe('auth-2');
    });

    it('falls back to "card" for empty or non-alphanumeric input', () => {
      const existing = new Set<string>();
      expect(generateSlug('   !@#$%^   ', existing)).toBe('card');
    });
  });

  describe('extractLinks & computeBacklinks', () => {
    it('extracts unique wiki-links with or without display titles', () => {
      const body = 'See [[#auth-jwt|JWT Auth]] and also [[#db-postgres]] as well as [[#auth-jwt]].';
      const links = extractLinks(body);
      expect(links).toEqual(['auth-jwt', 'db-postgres']);
    });

    it('computes accurate backlinks across cross-referencing cards', () => {
      const cards: Record<string, CardNode> = {
        'card-a': {
          id: 'card-a',
          title: 'Card A',
          body: 'References [[#card-b|Card B]] and [[#card-c]].',
          status: 'ready',
          parentId: null,
          order: 0,
          links: ['card-b', 'card-c'],
        },
        'card-b': {
          id: 'card-b',
          title: 'Card B',
          body: 'References [[#card-c|Card C]].',
          status: 'draft',
          parentId: null,
          order: 1,
          links: ['card-c'],
        },
        'card-c': {
          id: 'card-c',
          title: 'Card C',
          body: 'Terminal node with no outbound links.',
          status: 'done',
          parentId: null,
          order: 2,
          links: [],
        },
      };

      const backlinks = computeBacklinks(cards);
      expect(backlinks['card-a']).toEqual([]);
      expect(backlinks['card-b']).toEqual(['card-a']);
      expect(backlinks['card-c']).toContain('card-a');
      expect(backlinks['card-c']).toContain('card-b');
    });

    it('updates linked titles when a referenced card is renamed', () => {
      const cards: Record<string, CardNode> = {
        'card-a': {
          id: 'card-a',
          title: 'Card A',
          body: 'Check [[#target-card|Old Title]] and [[#target-card]] here.',
          status: 'draft',
          parentId: null,
          order: 0,
          links: ['target-card'],
        },
      };

      const updated = updateLinkedTitles(cards, 'target-card', 'New Modern Title');
      expect(updated['card-a'].body).toContain('[[#target-card|New Modern Title]]');
      expect(updated['card-a'].body).not.toContain('Old Title');
    });
  });

  describe('Round-trip Markdown Serialization and Parsing', () => {
    it('parses ATX Markdown into hierarchical Miller columns', () => {
      const markdown = `---
title: "Technical Specification"
mode: "plain"
---

# Column 1 Root A
<!-- card:id="root-a" status="ready" role="context" -->
Body of root item A.

## Column 2 Child A.1
<!-- card:id="child-a1" status="in-progress" role="task" -->
Body of child item A.1.

### Column 3 Grandchild A.1.1
<!-- card:id="grandchild-a11" status="draft" role="spec" -->
Body of grandchild.

# Column 1 Root B
<!-- card:id="root-b" status="done" role="context" -->
Body of root item B.
`;

      const doc = markdownToTree(markdown);
      expect(doc.title).toBe('Technical Specification');
      expect(doc.mode).toBe('plain');

      const cards = doc.cards;
      expect(cards['root-a']).toBeDefined();
      expect(cards['root-a'].title).toBe('Column 1 Root A');
      expect(cards['root-a'].parentId).toBeNull();
      expect(cards['root-a'].status).toBe('ready');

      expect(cards['child-a1']).toBeDefined();
      expect(cards['child-a1'].parentId).toBe('root-a');
      expect(cards['child-a1'].status).toBe('in-progress');

      expect(cards['grandchild-a11']).toBeDefined();
      expect(cards['grandchild-a11'].parentId).toBe('child-a1');

      expect(cards['root-b']).toBeDefined();
      expect(cards['root-b'].parentId).toBeNull();
    });

    it('serializes a tree of cards back to clean Markdown with frontmatter', () => {
      const docState: DocumentState = {
        title: 'Project Roadmap',
        mode: 'agentic',
        cards: {
          'root-1': {
            id: 'root-1',
            title: 'Frontend Architecture',
            body: 'Detailed frontend specs.',
            status: 'ready',
            role: 'context',
            parentId: null,
            order: 0,
            links: [],
          },
          'child-1': {
            id: 'child-1',
            title: 'Design System',
            body: 'Tailwind and component tokens.',
            status: 'in-progress',
            role: 'task',
            parentId: 'root-1',
            order: 0,
            links: [],
          },
        },
      };

      const serializedMd = treeToMarkdown(docState);
      expect(serializedMd).toContain('title: "Project Roadmap"');
      expect(serializedMd).toContain('mode: "agentic"');
      expect(serializedMd).toContain('# Frontend Architecture');
      expect(serializedMd).toContain('## Design System');
      expect(serializedMd).toContain('Detailed frontend specs.');
    });

    it('guarantees round-trip fidelity: tree -> markdown -> tree preserves structure', () => {
      const originalDoc: DocumentState = {
        title: 'E-Commerce Platform',
        mode: 'plain',
        cards: {
          r1: {
            id: 'r1',
            title: 'Checkout Flow',
            body: 'User enters cart and pays with [[#r2|Stripe]].',
            status: 'ready',
            parentId: null,
            order: 0,
            links: ['r2'],
          },
          r2: {
            id: 'r2',
            title: 'Payment Gateway',
            body: 'PCI compliant payment service.',
            status: 'done',
            parentId: null,
            order: 1,
            links: [],
          },
          c1: {
            id: 'c1',
            title: 'One-Click Checkout',
            body: 'Accelerated Apple Pay / Google Pay button.',
            status: 'draft',
            parentId: 'r1',
            order: 0,
            links: [],
          },
        },
      };

      const markdown = treeToMarkdown(originalDoc);
      const parsedDoc = markdownToTree(markdown);

      expect(parsedDoc.title).toBe(originalDoc.title);
      expect(parsedDoc.mode).toBe(originalDoc.mode);
      expect(Object.keys(parsedDoc.cards).length).toBe(3);

      expect(parsedDoc.cards['r1'].title).toBe('Checkout Flow');
      expect(parsedDoc.cards['r1'].links).toContain('r2');
      expect(parsedDoc.cards['c1'].parentId).toBe('r1');
    });
  });
});
