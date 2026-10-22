import { setup, assign } from 'xstate';
import { CardNode, CardRole, CardStatus, DocumentMode, DocumentState, DOC_ROOT_ID } from '../types';
import { generateSlug, updateLinkedTitles, extractLinks, computeBacklinks } from '../lib/markdownEngine';
import { createDefaultStorageAdapter } from '../lib/storageAdapter';
import { getSampleDocument } from '../lib/sampleDocument';

export { DOC_ROOT_ID };

const storage = createDefaultStorageAdapter();

export interface WorkspaceContext {
  doc: DocumentState;
  activeCardId: string;
  editingDraft: {
    id: string;
    title: string;
    body: string;
    status: CardStatus;
    role?: CardRole;
    isNew?: boolean;
  } | null;
  linkSearchQuery: string;
  inspectingTab: 'xml' | 'markdown' | 'raw';
  inspectingScope: 'active' | 'all';
  lastSavedAt: number | null;
}

export type WorkspaceEvent =
  | { type: 'SELECT_CARD'; cardId: string }
  | { type: 'NAV_UP' }
  | { type: 'NAV_DOWN' }
  | { type: 'NAV_LEFT' }
  | { type: 'NAV_RIGHT' }
  | { type: 'START_EDITING'; cardId?: string }
  | { type: 'UPDATE_DRAFT'; title?: string; body?: string; status?: CardStatus; role?: CardRole }
  | { type: 'TRIGGER_AUTOCOMPLETE'; query: string }
  | { type: 'UPDATE_AUTOCOMPLETE_QUERY'; query: string }
  | { type: 'SELECT_LINK'; targetCardId: string; targetTitle: string }
  | { type: 'DISMISS_AUTOCOMPLETE' }
  | { type: 'COMMIT_DRAFT' }
  | { type: 'CANCEL_DRAFT' }
  | { type: 'CREATE_SIBLING'; belowCardId?: string }
  | { type: 'CREATE_CHILD'; parentCardId?: string }
  | { type: 'DELETE_CARD'; cardId: string }
  | { type: 'MOVE_CARD_ORDER'; cardId: string; direction: 'up' | 'down' }
  | { type: 'FOLLOW_LINK'; cardId: string }
  | { type: 'UPDATE_CARD_STATUS'; cardId: string; status: CardStatus }
  | { type: 'UPDATE_CARD_ROLE'; cardId: string; role: CardRole }
  | { type: 'SET_DOCUMENT_MODE'; mode: DocumentMode }
  | { type: 'SET_DOCUMENT_TITLE'; title: string }
  | { type: 'LOAD_DOCUMENT'; doc: DocumentState }
  | { type: 'RESET_TO_SAMPLE' }
  | { type: 'OPEN_INSPECT_SLICE'; tab?: 'xml' | 'markdown' | 'raw'; scope?: 'active' | 'all' }
  | { type: 'CLOSE_INSPECT_SLICE' }
  | { type: 'SET_INSPECT_TAB'; tab: 'xml' | 'markdown' | 'raw' }
  | { type: 'SET_INSPECT_SCOPE'; scope: 'active' | 'all' }
  | { type: 'DECOMPOSE_APPLY'; parentId: string; subCards: Array<{ title: string; body: string; role: CardRole }> };

export function getActiveLineage(activeCardId: string, cards: Record<string, CardNode>): string[] {
  const lineage: string[] = [];
  let curr: CardNode | undefined = cards[activeCardId];
  const visited = new Set<string>();

  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    lineage.unshift(curr.id);
    curr = curr.parentId ? cards[curr.parentId] : undefined;
  }
  return lineage;
}

export function getSiblings(cardId: string, cards: Record<string, CardNode>): CardNode[] {
  const card = cards[cardId];
  if (!card) return [];
  const parentId = card.parentId;
  return Object.values(cards)
    .filter((c) => c.parentId === parentId)
    .sort((a, b) => a.order - b.order);
}

export function getChildren(cardId: string, cards: Record<string, CardNode>): CardNode[] {
  return Object.values(cards)
    .filter((c) => c.parentId === cardId)
    .sort((a, b) => a.order - b.order);
}

export function getRootCards(cards: Record<string, CardNode>): CardNode[] {
  return Object.values(cards)
    .filter((c) => c.parentId === null)
    .sort((a, b) => a.order - b.order);
}

export function deleteCardFromContext(context: WorkspaceContext, cardId: string) {
  const cardToDelete = context.doc.cards[cardId];
  if (!cardToDelete) return {};

  // Find all descendants recursively
  const toDelete = new Set<string>([cardId]);
  let addedMore = true;
  while (addedMore) {
    addedMore = false;
    for (const c of Object.values(context.doc.cards)) {
      if (c.parentId && toDelete.has(c.parentId) && !toDelete.has(c.id)) {
        toDelete.add(c.id);
        addedMore = true;
      }
    }
  }

  const updatedCards: Record<string, CardNode> = {};
  for (const [id, c] of Object.entries(context.doc.cards)) {
    if (!toDelete.has(id)) {
      updatedCards[id] = c;
    }
  }

  // Determine next active card
  let nextActiveId = context.activeCardId;
  if (toDelete.has(context.activeCardId)) {
    const siblings = cardToDelete.parentId
      ? getChildren(cardToDelete.parentId, context.doc.cards)
      : getRootCards(context.doc.cards);
    const validSiblings = siblings.filter((s) => !toDelete.has(s.id));
    if (validSiblings.length > 0) {
      const prev = validSiblings.find((s) => s.order < cardToDelete.order);
      nextActiveId = prev ? prev.id : validSiblings[0].id;
    } else if (cardToDelete.parentId && updatedCards[cardToDelete.parentId]) {
      nextActiveId = cardToDelete.parentId;
    } else {
      const remainingRoots = getRootCards(updatedCards);
      nextActiveId = remainingRoots[0]?.id || '';
    }
  }

  if (Object.keys(updatedCards).length === 0) {
    const fallbackId = 'overview';
    updatedCards[fallbackId] = {
      id: fallbackId,
      title: 'Overview',
      body: '',
      status: 'draft',
      parentId: null,
      order: 0,
      links: [],
    };
    nextActiveId = fallbackId;
  }

  return {
    doc: { ...context.doc, cards: updatedCards },
    activeCardId: nextActiveId,
    editingDraft: null,
  };
}

export const workspaceMachine = setup({
  types: {
    context: {} as WorkspaceContext,
    events: {} as WorkspaceEvent,
  },
  actions: {
    persistToStorage: ({ context }) => {
      storage.saveDocument(context.doc);
    },
  },
}).createMachine({
  id: 'workspace',
  type: 'parallel',
  context: () => {
    const sample = getSampleDocument();
    const firstRoot = getRootCards(sample.cards)[0]?.id || 'arch-core';
    return {
      doc: sample,
      activeCardId: firstRoot,
      editingDraft: null,
      linkSearchQuery: '',
      inspectingTab: 'xml',
      inspectingScope: 'active',
      lastSavedAt: Date.now(),
    };
  },
  states: {
    interaction: {
      initial: 'navigating',
      states: {
        navigating: {
          on: {
            SELECT_CARD: {
              actions: assign({
                activeCardId: ({ event }) => event.cardId,
              }),
            },
            NAV_UP: {
              actions: assign({
                activeCardId: ({ context }) => {
                  const siblings = getSiblings(context.activeCardId, context.doc.cards);
                  const idx = siblings.findIndex((c) => c.id === context.activeCardId);
                  if (idx > 0) {
                    return siblings[idx - 1].id;
                  }
                  return context.activeCardId;
                },
              }),
            },
            NAV_DOWN: {
              actions: assign({
                activeCardId: ({ context }) => {
                  const siblings = getSiblings(context.activeCardId, context.doc.cards);
                  const idx = siblings.findIndex((c) => c.id === context.activeCardId);
                  if (idx >= 0 && idx < siblings.length - 1) {
                    return siblings[idx + 1].id;
                  }
                  return context.activeCardId;
                },
              }),
            },
            NAV_LEFT: {
              actions: assign({
                activeCardId: ({ context }) => {
                  if (context.activeCardId === DOC_ROOT_ID) {
                    return DOC_ROOT_ID;
                  }
                  const curr = context.doc.cards[context.activeCardId];
                  if (curr && curr.parentId && context.doc.cards[curr.parentId]) {
                    return curr.parentId;
                  }
                  if (curr && curr.parentId === null) {
                    return DOC_ROOT_ID;
                  }
                  return context.activeCardId;
                },
              }),
            },
            NAV_RIGHT: {
              actions: assign({
                activeCardId: ({ context }) => {
                  if (context.activeCardId === DOC_ROOT_ID) {
                    const roots = getRootCards(context.doc.cards);
                    if (roots.length > 0) {
                      return roots[0].id;
                    }
                    return context.activeCardId;
                  }
                  const children = getChildren(context.activeCardId, context.doc.cards);
                  if (children.length > 0) {
                    return children[0].id;
                  }
                  return context.activeCardId;
                },
              }),
            },
            START_EDITING: {
              target: 'editingCard',
              actions: assign({
                editingDraft: ({ context, event }) => {
                  const targetId = event.cardId || context.activeCardId;
                  if (targetId === DOC_ROOT_ID) {
                    return {
                      id: DOC_ROOT_ID,
                      title: context.doc.title,
                      body: '',
                      status: 'ready',
                      isNew: false,
                    };
                  }
                  const card = context.doc.cards[targetId];
                  if (!card) return null;
                  return {
                    id: card.id,
                    title: card.title,
                    body: card.body,
                    status: card.status,
                    role: card.role,
                    isNew: false,
                  };
                },
                activeCardId: ({ context, event }) => event.cardId || context.activeCardId,
              }),
            },
            CREATE_SIBLING: {
              guard: ({ context, event }) => (event.belowCardId || context.activeCardId) !== DOC_ROOT_ID,
              target: 'editingCard',
              actions: assign(({ context, event }) => {
                const targetCardId = event.belowCardId || context.activeCardId;
                const activeCard = context.doc.cards[targetCardId];
                const parentId = activeCard ? activeCard.parentId : null;
                const siblings = activeCard
                  ? getSiblings(activeCard.id, context.doc.cards)
                  : getRootCards(context.doc.cards);

                const existingIds = new Set(Object.keys(context.doc.cards));
                const newId = generateSlug('new-card', existingIds);

                const insertOrder = activeCard ? activeCard.order + 1 : siblings.length;

                // Shift subsequent siblings
                const updatedCards = { ...context.doc.cards };
                for (const sib of siblings) {
                  if (sib.order >= insertOrder) {
                    updatedCards[sib.id] = { ...sib, order: sib.order + 1 };
                  }
                }

                const newCard: CardNode = {
                  id: newId,
                  title: 'New Card Title',
                  body: '',
                  status: 'draft',
                  role: context.doc.mode === 'agentic' ? 'task' : undefined,
                  parentId,
                  order: insertOrder,
                  links: [],
                };
                updatedCards[newId] = newCard;

                return {
                  doc: { ...context.doc, cards: updatedCards },
                  activeCardId: newId,
                  editingDraft: {
                    id: newId,
                    title: newCard.title,
                    body: newCard.body,
                    status: newCard.status,
                    role: newCard.role,
                    isNew: true,
                  },
                };
              }),
            },
            CREATE_CHILD: {
              target: 'editingCard',
              actions: assign(({ context, event }) => {
                const rawParentId = event.parentCardId || context.activeCardId;
                const isFromDocRoot = rawParentId === DOC_ROOT_ID;
                const parentCardId = isFromDocRoot ? null : rawParentId;
                const children = isFromDocRoot
                  ? getRootCards(context.doc.cards)
                  : getChildren(rawParentId, context.doc.cards);

                const existingIds = new Set(Object.keys(context.doc.cards));
                const newId = generateSlug(isFromDocRoot ? 'new-card' : 'new-child', existingIds);

                const newCard: CardNode = {
                  id: newId,
                  title: isFromDocRoot ? 'New Card Title' : 'New Child Card',
                  body: '',
                  status: 'draft',
                  role: context.doc.mode === 'agentic' ? 'task' : undefined,
                  parentId: parentCardId,
                  order: children.length,
                  links: [],
                };

                const updatedCards = { ...context.doc.cards, [newId]: newCard };

                return {
                  doc: { ...context.doc, cards: updatedCards },
                  activeCardId: newId,
                  editingDraft: {
                    id: newId,
                    title: newCard.title,
                    body: newCard.body,
                    status: newCard.status,
                    role: newCard.role,
                    isNew: true,
                  },
                };
              }),
            },
            FOLLOW_LINK: {
              actions: assign({
                activeCardId: ({ context, event }) => {
                  return context.doc.cards[event.cardId] ? event.cardId : context.activeCardId;
                },
              }),
            },
            UPDATE_CARD_STATUS: {
              actions: assign(({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card) return {};
                return {
                  doc: {
                    ...context.doc,
                    cards: {
                      ...context.doc.cards,
                      [event.cardId]: { ...card, status: event.status },
                    },
                  },
                };
              }),
            },
            UPDATE_CARD_ROLE: {
              actions: assign(({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card) return {};
                return {
                  doc: {
                    ...context.doc,
                    cards: {
                      ...context.doc.cards,
                      [event.cardId]: { ...card, role: event.role },
                    },
                  },
                };
              }),
            },
            DELETE_CARD: {
              actions: assign(({ context, event }) => deleteCardFromContext(context, event.cardId)),
            },
            MOVE_CARD_ORDER: {
              actions: assign(({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card) return {};
                const siblings = getSiblings(card.id, context.doc.cards);
                const currIdx = siblings.findIndex((c) => c.id === card.id);
                if (currIdx === -1) return {};

                const swapIdx = event.direction === 'up' ? currIdx - 1 : currIdx + 1;
                if (swapIdx < 0 || swapIdx >= siblings.length) return {};

                const otherCard = siblings[swapIdx];
                const updatedCards = {
                  ...context.doc.cards,
                  [card.id]: { ...card, order: otherCard.order },
                  [otherCard.id]: { ...otherCard, order: card.order },
                };

                return {
                  doc: { ...context.doc, cards: updatedCards },
                };
              }),
            },
            SET_DOCUMENT_MODE: {
              actions: assign(({ context, event }) => ({
                doc: { ...context.doc, mode: event.mode },
              })),
            },
            SET_DOCUMENT_TITLE: {
              actions: assign(({ context, event }) => ({
                doc: { ...context.doc, title: event.title },
              })),
            },
            LOAD_DOCUMENT: {
              actions: assign(({ event }) => {
                const roots = getRootCards(event.doc.cards);
                return {
                  doc: event.doc,
                  activeCardId: roots[0]?.id || Object.keys(event.doc.cards)[0] || '',
                  editingDraft: null,
                };
              }),
            },
            RESET_TO_SAMPLE: {
              actions: assign(() => {
                const sample = getSampleDocument();
                return {
                  doc: sample,
                  activeCardId: 'arch-core',
                  editingDraft: null,
                };
              }),
            },
            OPEN_INSPECT_SLICE: {
              target: 'inspectingSlice',
              actions: assign({
                inspectingTab: ({ event }) => event.tab || 'xml',
                inspectingScope: ({ context, event }) =>
                  event.scope || (context.activeCardId === DOC_ROOT_ID ? 'all' : 'active'),
              }),
            },
            DECOMPOSE_APPLY: {
              actions: assign(({ context, event }) => {
                const { parentId, subCards } = event;
                const parent = context.doc.cards[parentId];
                if (!parent) return {};

                const existingChildren = getChildren(parentId, context.doc.cards);
                let nextOrder = existingChildren.length;
                const existingIds = new Set(Object.keys(context.doc.cards));
                const updatedCards = { ...context.doc.cards };

                let lastCreatedId = parentId;
                for (const sub of subCards) {
                  const id = generateSlug(sub.title || 'sub-task', existingIds);
                  updatedCards[id] = {
                    id,
                    title: sub.title,
                    body: sub.body,
                    status: 'draft',
                    role: sub.role || 'task',
                    parentId,
                    order: nextOrder++,
                    links: extractLinks(sub.body),
                  };
                  lastCreatedId = id;
                }

                return {
                  doc: { ...context.doc, cards: updatedCards },
                  activeCardId: lastCreatedId,
                };
              }),
            },
          },
        },
        editingCard: {
          initial: 'typing',
          states: {
            typing: {
              on: {
                UPDATE_DRAFT: {
                  actions: assign({
                    editingDraft: ({ context, event }) => {
                      if (!context.editingDraft) return null;
                      return {
                        ...context.editingDraft,
                        title: event.title !== undefined ? event.title : context.editingDraft.title,
                        body: event.body !== undefined ? event.body : context.editingDraft.body,
                        status: event.status !== undefined ? event.status : context.editingDraft.status,
                        role: event.role !== undefined ? event.role : context.editingDraft.role,
                      };
                    },
                  }),
                },
                TRIGGER_AUTOCOMPLETE: {
                  target: 'linkAutocomplete',
                  actions: assign({
                    linkSearchQuery: ({ event }) => event.query,
                  }),
                },
              },
            },
            linkAutocomplete: {
              on: {
                UPDATE_AUTOCOMPLETE_QUERY: {
                  actions: assign({
                    linkSearchQuery: ({ event }) => event.query,
                  }),
                },
                SELECT_LINK: {
                  target: 'typing',
                  actions: assign({
                    editingDraft: ({ context, event }) => {
                      if (!context.editingDraft) return null;
                      const linkSyntax = `[[#${event.targetCardId}|${event.targetTitle}]]`;
                      // Append or insert into body
                      const body = context.editingDraft.body;
                      const lastDoubleBracket = body.lastIndexOf('[[');
                      let newBody = body;
                      if (lastDoubleBracket !== -1) {
                        newBody = body.substring(0, lastDoubleBracket) + linkSyntax;
                      } else {
                        newBody = body + ' ' + linkSyntax;
                      }
                      return {
                        ...context.editingDraft,
                        body: newBody,
                      };
                    },
                    linkSearchQuery: () => '',
                  }),
                },
                DISMISS_AUTOCOMPLETE: {
                  target: 'typing',
                  actions: assign({
                    linkSearchQuery: () => '',
                  }),
                },
              },
            },
          },
          on: {
            COMMIT_DRAFT: {
              target: 'navigating',
              actions: assign(({ context }) => {
                const draft = context.editingDraft;
                if (!draft) return { editingDraft: null };

                if (draft.id === DOC_ROOT_ID) {
                  const newDocTitle = draft.title.trim() || context.doc.title || 'Untitled Document';
                  return {
                    doc: { ...context.doc, title: newDocTitle },
                    editingDraft: null,
                    activeCardId: DOC_ROOT_ID,
                  };
                }

                const existingCard = context.doc.cards[draft.id];
                const oldTitle = existingCard ? existingCard.title : '';
                const newTitle = draft.title.trim() || 'Untitled Card';

                const newLinks = extractLinks(draft.body);

                let updatedCards = {
                  ...context.doc.cards,
                  [draft.id]: {
                    id: draft.id,
                    title: newTitle,
                    body: draft.body,
                    status: draft.status,
                    role: draft.role,
                    parentId: existingCard ? existingCard.parentId : null,
                    order: existingCard ? existingCard.order : 0,
                    links: newLinks,
                  },
                };

                // If the title changed, automatically update display label in all referencing [[#card-id|Old Title]]
                if (oldTitle && oldTitle !== newTitle) {
                  updatedCards = updateLinkedTitles(updatedCards, draft.id, newTitle);
                }

                return {
                  doc: { ...context.doc, cards: updatedCards },
                  editingDraft: null,
                  activeCardId: draft.id,
                };
              }),
            },
            CANCEL_DRAFT: {
              target: 'navigating',
              actions: assign(({ context }) => {
                const draft = context.editingDraft;
                // If it was a newly created card that was cancelled and empty, clean it up
                if (draft?.isNew && !draft.body.trim() && draft.title === 'New Card Title') {
                  const updatedCards = { ...context.doc.cards };
                  delete updatedCards[draft.id];
                  const remainingRoots = getRootCards(updatedCards);
                  return {
                    doc: { ...context.doc, cards: updatedCards },
                    editingDraft: null,
                    activeCardId: remainingRoots[0]?.id || Object.keys(updatedCards)[0] || '',
                  };
                }
                return {
                  editingDraft: null,
                };
              }),
            },
            DELETE_CARD: {
              target: 'navigating',
              actions: assign(({ context, event }) => deleteCardFromContext(context, event.cardId)),
            },
          },
        },
        inspectingSlice: {
          on: {
            CLOSE_INSPECT_SLICE: {
              target: 'navigating',
            },
            SET_INSPECT_TAB: {
              actions: assign({
                inspectingTab: ({ event }) => event.tab,
              }),
            },
            SET_INSPECT_SCOPE: {
              actions: assign({
                inspectingScope: ({ event }) => event.scope,
              }),
            },
            SELECT_CARD: {
              actions: assign({
                activeCardId: ({ event }) => event.cardId,
              }),
            },
            DELETE_CARD: {
              actions: assign(({ context, event }) => deleteCardFromContext(context, event.cardId)),
            },
          },
        },
      },
    },
    documentSync: {
      initial: 'clean',
      states: {
        clean: {
          on: {
            'COMMIT_DRAFT': { target: 'dirty' },
            'UPDATE_CARD_STATUS': { target: 'dirty' },
            'UPDATE_CARD_ROLE': { target: 'dirty' },
            'DELETE_CARD': { target: 'dirty' },
            'MOVE_CARD_ORDER': { target: 'dirty' },
            'SET_DOCUMENT_MODE': { target: 'dirty' },
            'SET_DOCUMENT_TITLE': { target: 'dirty' },
            'LOAD_DOCUMENT': { target: 'dirty' },
            'RESET_TO_SAMPLE': { target: 'dirty' },
            'DECOMPOSE_APPLY': { target: 'dirty' },
          },
        },
        dirty: {
          after: {
            300: {
              target: 'saving',
            },
          },
          on: {
            'COMMIT_DRAFT': { target: 'dirty', reenter: true },
            'UPDATE_CARD_STATUS': { target: 'dirty', reenter: true },
            'UPDATE_CARD_ROLE': { target: 'dirty', reenter: true },
            'DELETE_CARD': { target: 'dirty', reenter: true },
            'MOVE_CARD_ORDER': { target: 'dirty', reenter: true },
            'SET_DOCUMENT_MODE': { target: 'dirty', reenter: true },
            'SET_DOCUMENT_TITLE': { target: 'dirty', reenter: true },
            'LOAD_DOCUMENT': { target: 'dirty', reenter: true },
            'RESET_TO_SAMPLE': { target: 'dirty', reenter: true },
            'DECOMPOSE_APPLY': { target: 'dirty', reenter: true },
          },
        },
        saving: {
          entry: ['persistToStorage', assign({ lastSavedAt: () => Date.now() })],
          always: {
            target: 'clean',
          },
        },
      },
    },
  },
});
