import { describe, it, expect } from 'vitest';
import { createActor } from 'xstate';
import { workspaceMachine, getSiblings, getChildren, getActiveLineage, DOC_ROOT_ID } from '../../machines/workspaceMachine';
import { DocumentState } from '../../types';

function createTestMachine(customDoc?: DocumentState) {
  const actor = createActor(workspaceMachine);
  actor.start();

  if (customDoc) {
    actor.send({ type: 'LOAD_DOCUMENT', doc: customDoc });
  }

  return actor;
}

const sampleDoc: DocumentState = {
  title: 'Test Blueprint',
  mode: 'plain',
  cards: {
    'root-1': {
      id: 'root-1',
      title: 'Root One',
      body: 'First root card',
      status: 'ready',
      role: 'context',
      parentId: null,
      order: 0,
      links: [],
    },
    'root-2': {
      id: 'root-2',
      title: 'Root Two',
      body: 'Second root card',
      status: 'draft',
      role: 'spec',
      parentId: null,
      order: 1,
      links: [],
    },
    'child-1': {
      id: 'child-1',
      title: 'Child 1.1',
      body: 'First child of root 1',
      status: 'in-progress',
      role: 'task',
      parentId: 'root-1',
      order: 0,
      links: [],
    },
    'child-2': {
      id: 'child-2',
      title: 'Child 1.2',
      body: 'Second child of root 1',
      status: 'done',
      role: 'task',
      parentId: 'root-1',
      order: 1,
      links: [],
    },
  },
};

describe('Workspace State Machine Features', () => {
  describe('Card Selection & Navigation', () => {
    it('initializes with a valid active card', () => {
      const actor = createTestMachine(sampleDoc);
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.activeCardId).toBe('root-1');
      expect(snapshot.matches({ interaction: 'navigating' })).toBe(true);
    });

    it('selects arbitrary cards via SELECT_CARD', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'child-2' });
      expect(actor.getSnapshot().context.activeCardId).toBe('child-2');
    });

    it('navigates vertically between siblings via NAV_UP and NAV_DOWN', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });

      // Move down to next sibling
      actor.send({ type: 'NAV_DOWN' });
      expect(actor.getSnapshot().context.activeCardId).toBe('root-2');

      // Boundary: moving down past last sibling remains on last sibling
      actor.send({ type: 'NAV_DOWN' });
      expect(actor.getSnapshot().context.activeCardId).toBe('root-2');

      // Move up to previous sibling
      actor.send({ type: 'NAV_UP' });
      expect(actor.getSnapshot().context.activeCardId).toBe('root-1');

      // Boundary: moving up past first sibling remains on first sibling
      actor.send({ type: 'NAV_UP' });
      expect(actor.getSnapshot().context.activeCardId).toBe('root-1');
    });

    it('navigates horizontally across columns via NAV_LEFT and NAV_RIGHT', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });

      // NAV_RIGHT moves into child column (focuses first child)
      actor.send({ type: 'NAV_RIGHT' });
      expect(actor.getSnapshot().context.activeCardId).toBe('child-1');

      // NAV_LEFT moves back into parent in previous column
      actor.send({ type: 'NAV_LEFT' });
      expect(actor.getSnapshot().context.activeCardId).toBe('root-1');
    });
  });

  describe('Card Creation (Siblings and Children)', () => {
    it('creates a sibling card below the active card', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });
      actor.send({ type: 'CREATE_SIBLING', belowCardId: 'root-1' });

      const snapshot = actor.getSnapshot();
      const newCardId = snapshot.context.activeCardId;
      const newCard = snapshot.context.doc.cards[newCardId];

      expect(newCard).toBeDefined();
      expect(newCard.parentId).toBeNull();
      expect(newCard.order).toBe(1);
      // Automatically opens edit mode on the newly created sibling
      expect(snapshot.matches({ interaction: 'editingCard' })).toBe(true);
    });

    it('creates a child card under the active card in the next column', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-2' });
      actor.send({ type: 'CREATE_CHILD', parentCardId: 'root-2' });

      const snapshot = actor.getSnapshot();
      const newCardId = snapshot.context.activeCardId;
      const newCard = snapshot.context.doc.cards[newCardId];

      expect(newCard).toBeDefined();
      expect(newCard.parentId).toBe('root-2');
      expect(newCard.order).toBe(0);
      expect(snapshot.matches({ interaction: 'editingCard' })).toBe(true);
    });
  });

  describe('Inline Draft Editing Workflow', () => {
    it('manages draft lifecycle: START_EDITING -> UPDATE_DRAFT -> COMMIT_DRAFT', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });
      actor.send({ type: 'START_EDITING', cardId: 'root-1' });

      let snapshot = actor.getSnapshot();
      expect(snapshot.matches({ interaction: 'editingCard' })).toBe(true);
      expect(snapshot.context.editingDraft?.title).toBe('Root One');

      // Update draft without committing yet
      actor.send({
        type: 'UPDATE_DRAFT',
        title: 'Updated Root One Title',
        body: 'Updated body content',
        status: 'done',
      });

      snapshot = actor.getSnapshot();
      expect(snapshot.context.editingDraft?.title).toBe('Updated Root One Title');
      // Document still has old content until commit
      expect(snapshot.context.doc.cards['root-1'].title).toBe('Root One');

      // Commit draft
      actor.send({ type: 'COMMIT_DRAFT' });
      snapshot = actor.getSnapshot();
      expect(snapshot.matches({ interaction: 'navigating' })).toBe(true);
      expect(snapshot.context.doc.cards['root-1'].title).toBe('Updated Root One Title');
      expect(snapshot.context.doc.cards['root-1'].body).toBe('Updated body content');
      expect(snapshot.context.doc.cards['root-1'].status).toBe('done');
    });

    it('discards uncommitted draft changes on CANCEL_DRAFT', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });
      actor.send({ type: 'START_EDITING', cardId: 'root-1' });

      actor.send({
        type: 'UPDATE_DRAFT',
        title: 'This should be discarded',
      });

      actor.send({ type: 'CANCEL_DRAFT' });
      const snapshot = actor.getSnapshot();
      expect(snapshot.matches({ interaction: 'navigating' })).toBe(true);
      expect(snapshot.context.doc.cards['root-1'].title).toBe('Root One');
    });
  });

  describe('Card Reordering and Cascading Deletion', () => {
    it('moves card order up and down among siblings', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'child-1' });

      // Move child-1 down
      actor.send({ type: 'MOVE_CARD_ORDER', cardId: 'child-1', direction: 'down' });
      let cards = actor.getSnapshot().context.doc.cards;
      expect(cards['child-1'].order).toBe(1);
      expect(cards['child-2'].order).toBe(0);

      // Move child-1 back up
      actor.send({ type: 'MOVE_CARD_ORDER', cardId: 'child-1', direction: 'up' });
      cards = actor.getSnapshot().context.doc.cards;
      expect(cards['child-1'].order).toBe(0);
      expect(cards['child-2'].order).toBe(1);
    });

    it('recursively deletes a card and all of its descendants', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });

      // Deleting root-1 must also delete child-1 and child-2
      actor.send({ type: 'DELETE_CARD', cardId: 'root-1' });

      const cards = actor.getSnapshot().context.doc.cards;
      expect(cards['root-1']).toBeUndefined();
      expect(cards['child-1']).toBeUndefined();
      expect(cards['child-2']).toBeUndefined();

      // Only root-2 remains
      expect(Object.keys(cards)).toEqual(['root-2']);
      expect(actor.getSnapshot().context.activeCardId).toBe('root-2');
    });
  });

  describe('Document Settings and Title Features', () => {
    it('updates document mode between plain outliner and agentic specification', () => {
      const actor = createTestMachine(sampleDoc);
      expect(actor.getSnapshot().context.doc.mode).toBe('plain');

      actor.send({ type: 'SET_DOCUMENT_MODE', mode: 'agentic' });
      expect(actor.getSnapshot().context.doc.mode).toBe('agentic');
    });

    it('renames document title via SET_DOCUMENT_TITLE', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SET_DOCUMENT_TITLE', title: 'Comprehensive API Spec' });
      expect(actor.getSnapshot().context.doc.title).toBe('Comprehensive API Spec');
    });

    it('resets to sample architecture blueprint on RESET_TO_SAMPLE', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'RESET_TO_SAMPLE' });
      const snapshot = actor.getSnapshot();
      expect(Object.keys(snapshot.context.doc.cards).length).toBeGreaterThan(3);
    });

    it('supports Document Root Card selection, inline title editing, and full-document context slice', () => {
      const actor = createTestMachine(sampleDoc);
      actor.send({ type: 'SELECT_CARD', cardId: 'root-1' });

      // NAV_LEFT from top-level card focuses the Document Root Card
      actor.send({ type: 'NAV_LEFT' });
      expect(actor.getSnapshot().context.activeCardId).toBe(DOC_ROOT_ID);

      // Editing the Document Root Card updates the document title on commit
      actor.send({ type: 'START_EDITING', cardId: DOC_ROOT_ID });
      expect(actor.getSnapshot().context.editingDraft?.title).toBe('Test Blueprint');
      actor.send({ type: 'UPDATE_DRAFT', title: 'Renamed From Root Card' });
      actor.send({ type: 'COMMIT_DRAFT' });
      expect(actor.getSnapshot().context.doc.title).toBe('Renamed From Root Card');

      // Opening Context Slice while Document Root Card is active defaults scope to 'all'
      actor.send({ type: 'OPEN_INSPECT_SLICE' });
      expect(actor.getSnapshot().context.inspectingScope).toBe('all');
    });
  });
});
