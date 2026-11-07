import { CardNode, DocumentState } from '../types';
import { extractLinks, generateSlug } from './markdownEngine';
import { HUMAN_ACTOR, getChildCards, mergeDocuments, touchCard } from './specOps';

/**
 * Structural edits of the card tree (indent, outdent, split, merge) and undo history.
 *
 * Like specOps, every function is pure and returns a new document. Structural edits log a
 * `moved` / `split` / `merged` entry on the cards they change so agents can see them.
 */

type Cards = Record<string, CardNode>;

/** Rewrites `order` so the given siblings are 0..n-1 in array order. */
function renumber(cards: Cards, siblings: CardNode[]): Cards {
  const next = { ...cards };
  siblings.forEach((c, i) => {
    if (next[c.id].order !== i) next[c.id] = { ...next[c.id], order: i };
  });
  return next;
}

function siblingsOf(cards: Cards, card: CardNode): CardNode[] {
  return getChildCards(card.parentId, cards);
}

/** Makes the card the last child of the sibling above it. Returns null when there is none. */
export function indentCard(doc: DocumentState, cardId: string, actor = HUMAN_ACTOR): DocumentState | null {
  const card = doc.cards[cardId];
  if (!card) return null;
  const siblings = siblingsOf(doc.cards, card);
  const idx = siblings.findIndex((c) => c.id === cardId);
  if (idx <= 0) return null;
  const newParent = siblings[idx - 1];
  let cards: Cards = {
    ...doc.cards,
    [cardId]: touchCard(
      { ...card, parentId: newParent.id, order: getChildCards(newParent.id, doc.cards).length },
      actor,
      'moved',
      { note: `Indented under "${newParent.title}"` }
    ),
  };
  cards = renumber(cards, siblings.filter((c) => c.id !== cardId));
  return { ...doc, cards };
}

/** Moves the card out of its parent, to just below it. Returns null for top-level cards. */
export function outdentCard(doc: DocumentState, cardId: string, actor = HUMAN_ACTOR): DocumentState | null {
  const card = doc.cards[cardId];
  const parent = card?.parentId ? doc.cards[card.parentId] : undefined;
  if (!card || !parent) return null;
  const oldSiblings = siblingsOf(doc.cards, card).filter((c) => c.id !== cardId);
  const newSiblings = siblingsOf(doc.cards, parent);
  const parentIdx = newSiblings.findIndex((c) => c.id === parent.id);
  const moved = touchCard({ ...card, parentId: parent.parentId }, actor, 'moved', {
    note: `Outdented out of "${parent.title}"`,
  });
  newSiblings.splice(parentIdx + 1, 0, moved);
  let cards: Cards = { ...doc.cards, [cardId]: moved };
  cards = renumber(cards, oldSiblings);
  cards = renumber(cards, newSiblings);
  return { ...doc, cards };
}

/**
 * Splits a card at `offset` in its body: the text after the cursor becomes a new card right
 * below it. If that text starts with a short line, the line becomes the new card's title.
 */
export function splitCard(
  doc: DocumentState,
  cardId: string,
  body: string,
  offset: number,
  actor = HUMAN_ACTOR
): { doc: DocumentState; newId: string } | null {
  const card = doc.cards[cardId];
  if (!card) return null;
  const before = body.slice(0, offset).trimEnd();
  const after = body.slice(offset).replace(/^\s*\n/, '').trimStart();
  const [firstLine, ...rest] = after.split('\n');
  const headingLike = firstLine.replace(/^#+\s*/, '').trim();
  const useLine = !!headingLike && headingLike.length <= 80 && rest.length > 0;
  const title = useLine ? headingLike.replace(/^\*\*(.+)\*\*$/, '$1') : `${card.title} (continued)`;
  const newBody = useLine ? rest.join('\n').trim() : after;

  const siblings = siblingsOf(doc.cards, card);
  const idx = siblings.findIndex((c) => c.id === cardId);
  const newId = generateSlug(title, new Set(Object.keys(doc.cards)));
  const created = touchCard(
    {
      id: newId,
      title,
      body: newBody,
      status: card.status === 'done' ? 'draft' : card.status,
      ...(card.role ? { role: card.role } : {}),
      parentId: card.parentId,
      order: idx + 1,
      links: extractLinks(newBody),
    },
    actor,
    'created',
    { note: `Split from "${card.title}"` }
  );
  siblings.splice(idx + 1, 0, created);
  let cards: Cards = {
    ...doc.cards,
    [cardId]: touchCard({ ...card, body: before, links: extractLinks(before) }, actor, 'split', {
      note: `Text after the cursor moved to "${title}"`,
    }),
    [newId]: created,
  };
  cards = renumber(cards, siblings);
  return { doc: { ...doc, cards }, newId };
}

/**
 * Merges a card into the sibling above it: its title and body are appended to that card's body
 * and its children move under that card. Returns null when there is no card above.
 */
export function mergeWithPrevious(
  doc: DocumentState,
  cardId: string,
  actor = HUMAN_ACTOR
): { doc: DocumentState; targetId: string } | null {
  const card = doc.cards[cardId];
  if (!card) return null;
  const siblings = siblingsOf(doc.cards, card);
  const idx = siblings.findIndex((c) => c.id === cardId);
  if (idx <= 0) return null;
  const target = siblings[idx - 1];
  const body = [target.body.trimEnd(), `**${card.title}**`, card.body.trim()].filter(Boolean).join('\n\n');

  let cards: Cards = { ...doc.cards };
  delete cards[cardId];
  const targetChildren = getChildCards(target.id, doc.cards);
  const movedChildren = getChildCards(cardId, doc.cards);
  movedChildren.forEach((child, i) => {
    cards[child.id] = { ...child, parentId: target.id, order: targetChildren.length + i };
  });
  cards[target.id] = touchCard(
    {
      ...target,
      body,
      links: extractLinks(body),
      ...(card.acceptance || target.acceptance
        ? { acceptance: [target.acceptance, card.acceptance].filter(Boolean).join('\n') }
        : {}),
      ...(target.dependsOn || card.dependsOn
        ? { dependsOn: [...new Set([...(target.dependsOn ?? []), ...(card.dependsOn ?? [])])].filter((d) => d !== target.id && d !== cardId) }
        : {}),
    },
    actor,
    'merged',
    { note: `Merged "${card.title}" (#${cardId}) into this card` }
  );
  if (cards[target.id].dependsOn?.length === 0) delete cards[target.id].dependsOn;
  // Anything that depended on or linked to the merged card now points at the target.
  for (const c of Object.values(cards)) {
    if (c.dependsOn?.includes(cardId)) {
      const deps = [...new Set(c.dependsOn.map((d) => (d === cardId ? target.id : d)))].filter((d) => d !== c.id);
      cards[c.id] = { ...cards[c.id], dependsOn: deps };
      if (!deps.length) delete cards[c.id].dependsOn;
    }
    if (c.links.includes(cardId)) {
      const linkBody = cards[c.id].body.split(`[[#${cardId}|`).join(`[[#${target.id}|`);
      cards[c.id] = { ...cards[c.id], body: linkBody, links: extractLinks(linkBody) };
    }
  }
  cards = renumber(cards, siblings.filter((c) => c.id !== cardId).map((c) => cards[c.id]));
  return { doc: { ...doc, cards }, targetId: target.id };
}

// ---------------------------------------------------------------------------------------
// Undo history
// ---------------------------------------------------------------------------------------

/** One local change: the document just before and just after it. */
export interface HistoryEntry {
  before: DocumentState;
  after: DocumentState;
  label: string;
}

export const HISTORY_LIMIT = 100;

/**
 * Undo is a three-way merge rather than a snapshot restore: it reverts this change on top of
 * whatever the document is now. Edits that agents wrote to the file since are kept.
 */
export function undoEntry(entry: HistoryEntry, current: DocumentState): DocumentState {
  const doc = current === entry.after ? entry.before : mergeDocuments(entry.after, entry.before, current).doc;
  return bumpRevisions(doc, current);
}

export function redoEntry(entry: HistoryEntry, current: DocumentState): DocumentState {
  const doc = current === entry.before ? entry.after : mergeDocuments(entry.before, entry.after, current).doc;
  return bumpRevisions(doc, current);
}

/**
 * Revisions only ever go up, so an agent holding an old `rev` can't write over a card whose
 * content was restored by undo.
 */
function bumpRevisions(doc: DocumentState, current: DocumentState): DocumentState {
  const cards: Cards = { ...doc.cards };
  for (const [id, card] of Object.entries(cards)) {
    const prev = current.cards[id];
    if (prev && prev !== card && (prev.rev !== undefined || card.rev !== undefined)) {
      cards[id] = { ...card, rev: Math.max(prev.rev ?? 0, card.rev ?? 0) + 1 };
    }
  }
  return { ...doc, cards };
}
