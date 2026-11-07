import { describe, it, expect } from 'vitest';
import { createActor } from 'xstate';
import { indentCard, mergeWithPrevious, outdentCard, splitCard, undoEntry } from '../../lib/treeOps';
import { getChildCards } from '../../lib/specOps';
import { workspaceMachine } from '../../machines/workspaceMachine';
import { CardNode, DocumentState } from '../../types';

const card = (id: string, parentId: string | null, order: number, extra: Partial<CardNode> = {}): CardNode => ({
  id,
  title: id.toUpperCase(),
  body: `${id} body`,
  status: 'draft',
  parentId,
  order,
  links: [],
  ...extra,
});

const doc = (): DocumentState => ({
  title: 'Tree',
  mode: 'plain',
  cards: {
    a: card('a', null, 0),
    b: card('b', null, 1),
    c: card('c', null, 2, { links: ['b'], body: 'see [[#b|B]]' }),
    b1: card('b1', 'b', 0),
    b2: card('b2', 'b', 1, { dependsOn: ['b'] }),
  },
});

const order = (d: DocumentState, parent: string | null) => getChildCards(parent, d.cards).map((c) => c.id);

describe('structural edits', () => {
  it('indents a card under the sibling above it and closes the gap', () => {
    const next = indentCard(doc(), 'b')!;
    expect(order(next, null)).toEqual(['a', 'c']);
    expect(order(next, 'a')).toEqual(['b']);
    expect(next.cards.b.log?.at(-1)?.action).toBe('moved');
    expect(indentCard(doc(), 'a')).toBeNull();
  });

  it('outdents a card to just below its parent', () => {
    const next = outdentCard(doc(), 'b1')!;
    expect(order(next, null)).toEqual(['a', 'b', 'b1', 'c']);
    expect(order(next, 'b')).toEqual(['b2']);
    expect(outdentCard(doc(), 'a')).toBeNull();
  });

  it('splits at the cursor, using a short first line as the new title', () => {
    const body = 'Intro paragraph.\n\nSecond part\nDetails of the second part.';
    const { doc: next, newId } = splitCard(doc(), 'a', body, body.indexOf('Second'))!;
    expect(next.cards.a.body).toBe('Intro paragraph.');
    expect(next.cards[newId]).toMatchObject({ title: 'Second part', body: 'Details of the second part.', parentId: null });
    expect(order(next, null)).toEqual(['a', newId, 'b', 'c']);
  });

  it('merges into the previous sibling, moving children and rewiring links and dependencies', () => {
    const { doc: next, targetId } = mergeWithPrevious(doc(), 'b')!;
    expect(targetId).toBe('a');
    expect(next.cards.b).toBeUndefined();
    expect(next.cards.a.body).toBe('a body\n\n**B**\n\nb body');
    expect(order(next, 'a')).toEqual(['b1', 'b2']);
    expect(next.cards.b2.dependsOn).toEqual(['a']);
    expect(next.cards.c.body).toBe('see [[#a|B]]');
    expect(next.cards.c.links).toEqual(['a']);
    expect(order(next, null)).toEqual(['a', 'c']);
  });

  it('undo reverts a local change but keeps edits made by others since', () => {
    const before = doc();
    const after = indentCard(before, 'b')!;
    // An agent edits another card on disk after the local change.
    const current = { ...after, cards: { ...after.cards, c: { ...after.cards.c, status: 'done' as const } } };
    const undone = undoEntry({ before, after, label: 'Indent' }, current);
    expect(order(undone, null)).toEqual(['a', 'b', 'c']);
    expect(undone.cards.c.status).toBe('done');
    // Revisions never go backwards.
    expect(undone.cards.b.rev).toBeGreaterThan(after.cards.b.rev ?? 0);
  });
});

describe('workspace machine history', () => {
  const start = () => {
    const actor = createActor(workspaceMachine, { input: { doc: doc() } });
    actor.start();
    return actor;
  };

  it('undoes and redoes edits, including a committed draft', () => {
    const actor = start();
    actor.send({ type: 'SELECT_CARD', cardId: 'a' });
    actor.send({ type: 'START_EDITING' });
    actor.send({ type: 'UPDATE_DRAFT', title: 'Renamed' });
    actor.send({ type: 'COMMIT_DRAFT' });
    actor.send({ type: 'UPDATE_CARD_STATUS', cardId: 'a', status: 'ready' });
    expect(actor.getSnapshot().context.past.map((e) => e.label)).toEqual(['Edit card', 'Change status']);

    actor.send({ type: 'UNDO' });
    expect(actor.getSnapshot().context.doc.cards.a).toMatchObject({ title: 'Renamed', status: 'draft' });
    actor.send({ type: 'UNDO' });
    expect(actor.getSnapshot().context.doc.cards.a.title).toBe('A');
    actor.send({ type: 'REDO' });
    expect(actor.getSnapshot().context.doc.cards.a.title).toBe('Renamed');
    expect(actor.getSnapshot().context.future).toHaveLength(1);
  });

  it('undoing a new card removes it entirely', () => {
    const actor = start();
    actor.send({ type: 'SELECT_CARD', cardId: 'a' });
    actor.send({ type: 'CREATE_SIBLING' });
    actor.send({ type: 'UPDATE_DRAFT', title: 'Fresh' });
    actor.send({ type: 'COMMIT_DRAFT' });
    expect(Object.keys(actor.getSnapshot().context.doc.cards)).toHaveLength(6);
    actor.send({ type: 'UNDO' });
    expect(Object.keys(actor.getSnapshot().context.doc.cards).sort()).toEqual(['a', 'b', 'b1', 'b2', 'c']);
  });

  it('splits the card being edited at the cursor', () => {
    const actor = start();
    actor.send({ type: 'START_EDITING', cardId: 'a' });
    actor.send({ type: 'UPDATE_DRAFT', body: 'one\n\ntwo' });
    actor.send({ type: 'SPLIT_CARD', offset: 5 });
    const { doc: next, activeCardId, editingDraft } = actor.getSnapshot().context;
    expect(editingDraft).toBeNull();
    expect(next.cards.a.body).toBe('one');
    expect(next.cards[activeCardId]).toMatchObject({ title: 'A (continued)', body: 'two' });
    actor.send({ type: 'UNDO' });
    expect(actor.getSnapshot().context.doc.cards.a.body).toBe('a body');
  });

  it('toggles branch focus', () => {
    const actor = start();
    actor.send({ type: 'TOGGLE_FOCUS_BRANCH' });
    expect(actor.getSnapshot().context.focusBranch).toBe(true);
  });
});
