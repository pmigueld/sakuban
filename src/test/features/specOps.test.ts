import { describe, it, expect } from 'vitest';
import {
  SpecError,
  addChildCards,
  addNote,
  claimCard,
  completeCard,
  expireClaims,
  isWorkable,
  listWorkable,
  mergeDocuments,
  releaseCard,
  summarizeProgress,
  updateCard,
} from '../../lib/specOps';
import { DocumentSync, SpecBackend } from '../../lib/documentSync';
import { markdownToTree, treeToMarkdown } from '../../lib/markdownEngine';
import { CardNode, DocumentState } from '../../types';

const T0 = new Date('2026-11-04T10:00:00.000Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

const card = (id: string, extra: Partial<CardNode> = {}): CardNode => ({
  id,
  title: id,
  body: '',
  status: 'ready',
  parentId: null,
  order: 0,
  links: [],
  ...extra,
});

const makeDoc = (...cards: CardNode[]): DocumentState => ({
  title: 'Spec',
  mode: 'agentic',
  cards: Object.fromEntries(cards.map((c, i) => [c.id, { ...c, order: c.order || i }])),
});

const expectCode = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SpecError);
    expect((e as SpecError).code).toBe(code);
    return;
  }
  throw new Error(`expected SpecError ${code}`);
};

describe('claims', () => {
  it('claims a ready card, moves it in-progress and logs it', () => {
    const doc = claimCard(makeDoc(card('a')), 'a', 'agent-1', { now: T0, ttlMinutes: 15 });
    const a = doc.cards.a;
    expect(a).toMatchObject({ owner: 'agent-1', status: 'in-progress', rev: 1, claimExpiresAt: minutes(15).toISOString() });
    expect(a.log?.[0]).toMatchObject({ actor: 'agent-1', action: 'claimed' });
  });

  it('refuses a second agent while the claim is active, allows it after expiry', () => {
    const doc = claimCard(makeDoc(card('a')), 'a', 'agent-1', { now: T0, ttlMinutes: 15 });
    expectCode(() => claimCard(doc, 'a', 'agent-2', { now: minutes(5) }), 'CLAIMED_BY_OTHER');
    const later = claimCard(doc, 'a', 'agent-2', { now: minutes(16) });
    expect(later.cards.a.owner).toBe('agent-2');
  });

  it('refuses claims on cards with unfinished dependencies', () => {
    const doc = makeDoc(card('dep', { status: 'in-progress' }), card('a', { dependsOn: ['dep'] }));
    expectCode(() => claimCard(doc, 'a', 'agent-1', { now: T0 }), 'BLOCKED');
  });

  it('releases a claim back to ready', () => {
    const claimed = claimCard(makeDoc(card('a')), 'a', 'agent-1', { now: T0 });
    const released = releaseCard(claimed, 'a', 'agent-1', { now: minutes(1) });
    expect(released.cards.a.owner).toBeUndefined();
    expect(released.cards.a.status).toBe('ready');
    expectCode(() => releaseCard(claimed, 'a', 'agent-2', { now: minutes(1) }), 'CLAIMED_BY_OTHER');
  });

  it('expires stale claims', () => {
    const claimed = claimCard(makeDoc(card('a')), 'a', 'agent-1', { now: T0, ttlMinutes: 10 });
    expect(expireClaims(claimed, minutes(5))).toBe(claimed);
    const expired = expireClaims(claimed, minutes(11));
    expect(expired.cards.a.status).toBe('ready');
    expect(expired.cards.a.owner).toBeUndefined();
    expect(expired.cards.a.log?.at(-1)?.action).toBe('claim by agent-1 expired');
  });
});

describe('updates', () => {
  it('rejects writes based on a stale revision', () => {
    const doc = updateCard(makeDoc(card('a')), 'a', 'human', { body: 'v1' }, { now: T0 });
    expect(doc.cards.a.rev).toBe(1);
    expectCode(() => updateCard(doc, 'a', 'agent-1', { body: 'v2' }, { expectedRev: 0 }), 'STALE_REVISION');
    expect(updateCard(doc, 'a', 'agent-1', { body: 'v2' }, { expectedRev: 1 }).cards.a.body).toBe('v2');
  });

  it('requires an outcome before a card can be marked done', () => {
    const doc = makeDoc(card('a'));
    expectCode(() => updateCard(doc, 'a', 'agent', { status: 'done' }), 'OUTCOME_REQUIRED');
    const done = completeCard(doc, 'a', 'agent', 'Implemented and tested.', { now: T0 });
    expect(done.cards.a).toMatchObject({ status: 'done', outcome: 'Implemented and tested.' });
  });

  it('updates link labels across the document when a title changes', () => {
    const doc = makeDoc(card('a'), card('b', { body: 'see [[#a|a]]', links: ['a'] }));
    const next = updateCard(doc, 'a', 'human', { title: 'Alpha' });
    expect(next.cards.b.body).toBe('see [[#a|Alpha]]');
  });

  it('coalesces repeated edits by the same actor in the log', () => {
    let doc = updateCard(makeDoc(card('a')), 'a', 'human', { body: '1' }, { now: T0 });
    doc = updateCard(doc, 'a', 'human', { body: '2' }, { now: minutes(2) });
    expect(doc.cards.a.log).toHaveLength(1);
    expect(doc.cards.a.rev).toBe(2);
    doc = addNote(doc, 'a', 'human', 'Chose Postgres over SQLite for concurrency.', { now: minutes(3) });
    expect(doc.cards.a.log).toHaveLength(2);
  });
});

describe('workable slices', () => {
  it('lists ready, unblocked, unclaimed leaf cards', () => {
    const doc = makeDoc(
      card('parent'),
      card('child-1', { parentId: 'parent' }),
      card('child-2', { parentId: 'parent', dependsOn: ['child-1'] }),
      card('draft', { status: 'draft' })
    );
    expect(listWorkable(doc, T0).map((c) => c.id)).toEqual(['child-1']);
    const done = completeCard(doc, 'child-1', 'a', 'ok');
    expect(listWorkable(done, T0).map((c) => c.id)).toEqual(['child-2']);
    expect(isWorkable(done.cards.parent, done.cards, T0)).toBe(false);
    expect(summarizeProgress(done, T0)).toMatchObject({ total: 4, workable: 1, byStatus: { done: 1, ready: 2, draft: 1 } });
  });

  it('adds children with dependencies on new siblings', () => {
    const { doc, ids } = addChildCards(makeDoc(card('p')), 'p', 'agent', [
      { title: 'Schema', acceptance: '- [ ] migrations' },
      { title: 'API', dependsOn: ['schema'] },
    ]);
    expect(ids).toEqual(['schema', 'api']);
    expect(doc.cards.api).toMatchObject({ parentId: 'p', order: 1, dependsOn: ['schema'], role: 'task', status: 'draft' });
    expectCode(() => addChildCards(doc, 'p', 'agent', [{ title: 'X', dependsOn: ['nope'] }]), 'INVALID');
  });
});

describe('three-way merge', () => {
  const base = makeDoc(card('a', { body: 'A' }), card('b', { body: 'B' }), card('c', { body: 'C' }));

  it('combines non-overlapping edits from both sides', () => {
    const mine = updateCard(base, 'a', 'human', { body: 'A mine' });
    const theirs = claimCard(updateCard(base, 'b', 'agent', { body: 'B theirs' }), 'c', 'agent');
    const { doc, conflicts } = mergeDocuments(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc.cards.a.body).toBe('A mine');
    expect(doc.cards.b.body).toBe('B theirs');
    expect(doc.cards.c.owner).toBe('agent');
  });

  it('keeps local edits and reports a conflict when both sides change the same field', () => {
    const mine = updateCard(base, 'a', 'human', { body: 'mine' }, { now: T0 });
    const theirs = updateCard(base, 'a', 'agent', { body: 'theirs', status: 'blocked' }, { now: minutes(1) });
    const { doc, conflicts } = mergeDocuments(base, mine, theirs);
    expect(doc.cards.a.body).toBe('mine');
    expect(doc.cards.a.status).toBe('blocked');
    expect(conflicts).toEqual(['card "a" body']);
    expect(doc.cards.a.log?.map((e) => e.actor)).toEqual(['human', 'agent']);
    expect(doc.cards.a.rev).toBe(2);
  });

  it('keeps cards added on either side and an edited card deleted on the other', () => {
    const mine = { ...base, cards: { ...base.cards, mine: card('mine') } };
    const theirsCards: Record<string, CardNode> = { ...base.cards, theirs: card("theirs") };
    delete theirsCards.a;
    const theirs = { ...base, cards: theirsCards };
    const merged = mergeDocuments(base, updateCard(mine, 'a', 'human', { body: 'edited' }), theirs);
    expect(Object.keys(merged.doc.cards).sort()).toEqual(['a', 'b', 'c', 'mine', 'theirs']);
    expect(merged.conflicts[0]).toMatch(/deleted on one side/);

    const cleanDelete = mergeDocuments(base, base, theirs);
    expect(cleanDelete.doc.cards.a).toBeUndefined();
  });
});

class MemoryBackend implements SpecBackend {
  readonly kind = 'file' as const;
  readonly label = 'memory';
  writes = 0;
  constructor(public text: string | null) {}
  async read() {
    return this.text;
  }
  async write(text: string) {
    this.writes++;
    this.text = text;
  }
}

describe('DocumentSync', () => {
  const initial = makeDoc(card('a', { body: 'A' }), card('b', { body: 'B' }));

  it('merges an agent edit made on disk with unsaved local edits', async () => {
    const backend = new MemoryBackend(treeToMarkdown(initial));
    const sync = new DocumentSync(backend);
    const loaded = (await sync.load())!.doc;

    // Agent edits card b directly in the file.
    backend.text = treeToMarkdown(updateCard(markdownToTree(backend.text!), 'b', 'agent', { body: 'B agent' }));
    // Human edits card a in the app and saves.
    const result = await sync.save(updateCard(loaded, 'a', 'human', { body: 'A human' }));

    expect(result.externalChange).toBe(true);
    const onDisk = markdownToTree(backend.text!);
    expect(onDisk.cards.a.body).toBe('A human');
    expect(onDisk.cards.b.body).toBe('B agent');
  });

  it('refresh returns null when nothing changed and does not write for pure external changes', async () => {
    const backend = new MemoryBackend(treeToMarkdown(initial));
    const sync = new DocumentSync(backend);
    const loaded = (await sync.load())!.doc;
    expect(await sync.refresh(loaded)).toBeNull();

    backend.text = treeToMarkdown(updateCard(loaded, 'b', 'agent', { body: 'B agent' }));
    const writesBefore = backend.writes;
    const result = await sync.refresh(loaded);
    expect(result?.doc.cards.b.body).toBe('B agent');
    expect(backend.writes).toBe(writesBefore);
  });
});

describe('dependency cycles', () => {
  it('rejects updates that would create a cycle', () => {
    const doc = makeDoc(card('a', { dependsOn: ['b'] }), card('b'));
    expectCode(() => updateCard(doc, 'b', 'human', { dependsOn: ['a'] }), 'INVALID');
    expect(updateCard(doc, 'b', 'human', { dependsOn: [] }).cards.b.dependsOn).toBeUndefined();
  });
});
