import { setup, assign } from 'xstate';
import {
  AgentDecompositionResult,
  CardDraft,
  CardNode,
  CardRole,
  CardStatus,
  DocumentMode,
  DocumentState,
  DraftPatch,
  DOC_ROOT_ID,
} from '../types';
import { generateSlug, updateLinkedTitles, extractLinks, computeBacklinks } from '../lib/markdownEngine';
import { getSampleDocument } from '../lib/sampleDocument';
import { HUMAN_ACTOR, findDependencyCycles, mergeDocuments, releaseCard, touchCard } from '../lib/specOps';
import {
  HISTORY_LIMIT,
  HistoryEntry,
  indentCard,
  mergeWithPrevious,
  outdentCard,
  redoEntry,
  splitCard,
  undoEntry,
} from '../lib/treeOps';

export { DOC_ROOT_ID };

export interface WorkspaceContext {
  doc: DocumentState;
  activeCardId: string;
  editingDraft: CardDraft | null;
  linkSearchQuery: string;
  inspectingTab: 'xml' | 'markdown' | 'raw';
  inspectingScope: 'active' | 'all';
  lastSavedAt: number | null;
  /** Local changes that can be undone, oldest first. */
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** The document when the current draft started (undo of a commit returns to it). */
  draftBase: DocumentState | null;
  /** Branch focus: the canvas shows only the active card's ancestors and descendants. */
  focusBranch: boolean;
}

export type WorkspaceEvent =
  | { type: 'SELECT_CARD'; cardId: string }
  | { type: 'NAV_UP' }
  | { type: 'NAV_DOWN' }
  | { type: 'NAV_LEFT' }
  | { type: 'NAV_RIGHT' }
  | { type: 'START_EDITING'; cardId?: string }
  | ({ type: 'UPDATE_DRAFT' } & DraftPatch)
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
  | { type: 'RELEASE_CLAIM'; cardId: string }
  | { type: 'SET_DOCUMENT_MODE'; mode: DocumentMode }
  | { type: 'SET_DOCUMENT_TITLE'; title: string }
  | { type: 'LOAD_DOCUMENT'; doc: DocumentState }
  /**
   * A newer version arrived from storage. `base` is the document the sync started from;
   * if local edits happened since, they are merged on top instead of being discarded.
   */
  | { type: 'EXTERNAL_DOCUMENT_CHANGED'; doc: DocumentState; base?: DocumentState }
  | { type: 'RESET_TO_SAMPLE' }
  | { type: 'OPEN_INSPECT_SLICE'; tab?: 'xml' | 'markdown' | 'raw'; scope?: 'active' | 'all' }
  | { type: 'CLOSE_INSPECT_SLICE' }
  | { type: 'SET_INSPECT_TAB'; tab: 'xml' | 'markdown' | 'raw' }
  | { type: 'SET_INSPECT_SCOPE'; scope: 'active' | 'all' }
  | { type: 'DECOMPOSE_APPLY'; parentId: string; subCards: AgentDecompositionResult[]; source?: string }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'INDENT_CARD'; cardId?: string }
  | { type: 'OUTDENT_CARD'; cardId?: string }
  /** Split the card being edited at `offset` in its draft body. */
  | { type: 'SPLIT_CARD'; offset: number }
  | { type: 'MERGE_WITH_PREVIOUS'; cardId?: string }
  | { type: 'TOGGLE_FOCUS_BRANCH' }
  /** Replace the document with an edited version (agent studio mutations), as one undo step. */
  | { type: 'APPLY_DOCUMENT'; doc: DocumentState; label: string; activeCardId?: string };

/** Events that change the document and therefore schedule a save. */
const DOCUMENT_EDITS = [
  'COMMIT_DRAFT',
  'UPDATE_CARD_STATUS',
  'UPDATE_CARD_ROLE',
  'RELEASE_CLAIM',
  'DELETE_CARD',
  'MOVE_CARD_ORDER',
  'SET_DOCUMENT_MODE',
  'SET_DOCUMENT_TITLE',
  'LOAD_DOCUMENT',
  'RESET_TO_SAMPLE',
  'DECOMPOSE_APPLY',
  'UNDO',
  'REDO',
  'INDENT_CARD',
  'OUTDENT_CARD',
  'SPLIT_CARD',
  'MERGE_WITH_PREVIOUS',
  'APPLY_DOCUMENT',
] as const;

/**
 * Wraps a context update so that, if it changes the document, the change becomes one undo step.
 * `before` defaults to the current document.
 */
function recorded<E extends WorkspaceEvent>(
  label: string | ((event: E) => string),
  update: (args: { context: WorkspaceContext; event: E }) => Partial<WorkspaceContext>,
  before?: (context: WorkspaceContext) => DocumentState | null | undefined
) {
  return (args: { context: WorkspaceContext; event: E }): Partial<WorkspaceContext> => {
    const { context } = args;
    const result = update(args);
    if (!result.doc || result.doc === context.doc) return result;
    const entry: HistoryEntry = {
      before: before?.(context) ?? context.doc,
      after: result.doc,
      label: typeof label === 'string' ? label : label(args.event),
    };
    return { ...result, past: [...context.past, entry].slice(-HISTORY_LIMIT), future: [], draftBase: null };
  };
}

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
    input: {} as { doc?: DocumentState } | undefined,
  },
  actions: {
    // Provided by the host (see App.tsx) so the machine stays storage-agnostic.
    persistToStorage: () => {},
  },
}).createMachine({
  id: 'workspace',
  type: 'parallel',
  context: ({ input }) => {
    const doc = input?.doc ?? getSampleDocument();
    const firstRoot = getRootCards(doc.cards)[0]?.id || Object.keys(doc.cards)[0] || DOC_ROOT_ID;
    return {
      doc,
      activeCardId: firstRoot,
      editingDraft: null,
      linkSearchQuery: '',
      inspectingTab: 'xml',
      inspectingScope: 'active',
      lastSavedAt: Date.now(),
      past: [],
      future: [],
      draftBase: null,
      focusBranch: false,
    };
  },
  on: {
    // A newer version arrived from disk (agent edit, another window). Replace the document
    // without marking it dirty, keeping the selection and any in-progress draft.
    EXTERNAL_DOCUMENT_CHANGED: {
      actions: assign(({ context, event }) => {
        const doc =
          event.base && event.base !== context.doc
            ? mergeDocuments(event.base, context.doc, event.doc).doc
            : event.doc;
        const cards = doc.cards;
        // Keep the draft's starting point in step so undoing the commit keeps the agent edits.
        const draftBase = context.draftBase
          ? mergeDocuments(context.doc, context.draftBase, doc).doc
          : null;
        const keepActive = context.activeCardId === DOC_ROOT_ID || !!cards[context.activeCardId];
        return {
          doc,
          draftBase,
          activeCardId: keepActive
            ? context.activeCardId
            : getRootCards(cards)[0]?.id || Object.keys(cards)[0] || DOC_ROOT_ID,
        };
      }),
    },
  },
  states: {
    interaction: {
      on: {
        TOGGLE_FOCUS_BRANCH: {
          actions: assign({ focusBranch: ({ context }) => !context.focusBranch }),
        },
      },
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
                      body: context.doc.preamble ?? '',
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
                    acceptance: card.acceptance,
                    outcome: card.outcome,
                    dependsOn: card.dependsOn,
                    isNew: false,
                  };
                },
                activeCardId: ({ context, event }) => event.cardId || context.activeCardId,
                draftBase: ({ context }) => context.doc,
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
                  draftBase: context.doc,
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
                  draftBase: context.doc,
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
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'UPDATE_CARD_STATUS' }>>('Change status', ({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card) return {};
                return {
                  doc: {
                    ...context.doc,
                    cards: {
                      ...context.doc.cards,
                      [event.cardId]:
                        card.status === event.status
                          ? card
                          : touchCard(
                              { ...card, status: event.status },
                              HUMAN_ACTOR,
                              `status ${card.status}→${event.status}`
                            ),
                    },
                  },
                };
              })),
            },
            UPDATE_CARD_ROLE: {
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'UPDATE_CARD_ROLE' }>>('Change role', ({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card) return {};
                return {
                  doc: {
                    ...context.doc,
                    cards: {
                      ...context.doc.cards,
                      [event.cardId]:
                        card.role === event.role
                          ? card
                          : touchCard({ ...card, role: event.role }, HUMAN_ACTOR, 'edited role'),
                    },
                  },
                };
              })),
            },
            RELEASE_CLAIM: {
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'RELEASE_CLAIM' }>>('Release claim', ({ context, event }) => {
                const card = context.doc.cards[event.cardId];
                if (!card?.owner) return {};
                return {
                  doc: releaseCard(context.doc, event.cardId, HUMAN_ACTOR, {
                    force: true,
                    note: `Released claim held by ${card.owner}`,
                  }),
                };
              })),
            },
            DELETE_CARD: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'DELETE_CARD' }>>('Delete card', ({ context, event }) =>
                  deleteCardFromContext(context, event.cardId)
                )
              ),
            },
            MOVE_CARD_ORDER: {
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'MOVE_CARD_ORDER' }>>('Move card', ({ context, event }) => {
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
              })),
            },
            SET_DOCUMENT_MODE: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'SET_DOCUMENT_MODE' }>>('Change mode', ({ context, event }) => ({
                  doc: { ...context.doc, mode: event.mode },
                }))
              ),
            },
            SET_DOCUMENT_TITLE: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'SET_DOCUMENT_TITLE' }>>('Rename document', ({ context, event }) => ({
                  doc: { ...context.doc, title: event.title },
                }))
              ),
            },
            INDENT_CARD: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'INDENT_CARD' }>>('Indent card', ({ context, event }) => {
                  const doc = indentCard(context.doc, event.cardId ?? context.activeCardId);
                  return doc ? { doc } : {};
                })
              ),
            },
            OUTDENT_CARD: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'OUTDENT_CARD' }>>('Outdent card', ({ context, event }) => {
                  const doc = outdentCard(context.doc, event.cardId ?? context.activeCardId);
                  return doc ? { doc } : {};
                })
              ),
            },
            MERGE_WITH_PREVIOUS: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'MERGE_WITH_PREVIOUS' }>>('Merge cards', ({ context, event }) => {
                  const result = mergeWithPrevious(context.doc, event.cardId ?? context.activeCardId);
                  return result ? { doc: result.doc, activeCardId: result.targetId } : {};
                })
              ),
            },
            APPLY_DOCUMENT: {
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'APPLY_DOCUMENT' }>>((event) => event.label, ({ context, event }) => ({
                  doc: event.doc,
                  activeCardId:
                    event.activeCardId && event.doc.cards[event.activeCardId]
                      ? event.activeCardId
                      : event.doc.cards[context.activeCardId] || context.activeCardId === DOC_ROOT_ID
                        ? context.activeCardId
                        : getRootCards(event.doc.cards)[0]?.id || DOC_ROOT_ID,
                }))
              ),
            },
            UNDO: {
              guard: ({ context }) => context.past.length > 0,
              actions: assign(({ context }) => {
                const entry = context.past[context.past.length - 1];
                const doc = undoEntry(entry, context.doc);
                return {
                  doc,
                  past: context.past.slice(0, -1),
                  future: [...context.future, { before: doc, after: context.doc, label: entry.label }],
                  activeCardId: doc.cards[context.activeCardId] || context.activeCardId === DOC_ROOT_ID
                    ? context.activeCardId
                    : getRootCards(doc.cards)[0]?.id || DOC_ROOT_ID,
                };
              }),
            },
            REDO: {
              guard: ({ context }) => context.future.length > 0,
              actions: assign(({ context }) => {
                const entry = context.future[context.future.length - 1];
                const doc = redoEntry(entry, context.doc);
                return {
                  doc,
                  future: context.future.slice(0, -1),
                  past: [...context.past, { before: context.doc, after: doc, label: entry.label }],
                  activeCardId: doc.cards[context.activeCardId] || context.activeCardId === DOC_ROOT_ID
                    ? context.activeCardId
                    : getRootCards(doc.cards)[0]?.id || DOC_ROOT_ID,
                };
              }),
            },
            LOAD_DOCUMENT: {
              actions: assign(({ event }) => {
                const roots = getRootCards(event.doc.cards);
                return {
                  doc: event.doc,
                  activeCardId: roots[0]?.id || Object.keys(event.doc.cards)[0] || '',
                  editingDraft: null,
                  past: [],
                  future: [],
                };
              }),
            },
            RESET_TO_SAMPLE: {
              actions: assign(() => {
                const sample = getSampleDocument();
                return {
                  doc: sample,
                  activeCardId: getRootCards(sample.cards)[0]?.id || DOC_ROOT_ID,
                  editingDraft: null,
                  past: [],
                  future: [],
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
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'DECOMPOSE_APPLY' }>>('Add proposed cards', ({ context, event }) => {
                const { parentId, subCards, source } = event;
                const parent = context.doc.cards[parentId];
                if (!parent) return {};

                const existingChildren = getChildren(parentId, context.doc.cards);
                let nextOrder = existingChildren.length;
                const existingIds = new Set(Object.keys(context.doc.cards));
                const updatedCards = { ...context.doc.cards };

                let lastCreatedId = parentId;
                const idByTitle = new Map<string, string>();
                const created: Array<[string, AgentDecompositionResult]> = [];
                for (const sub of subCards) {
                  const id = generateSlug(sub.title || 'sub-task', existingIds);
                  idByTitle.set(sub.title.trim().toLowerCase(), id);
                  created.push([id, sub]);
                }
                for (const [id, sub] of created) {
                  const card: CardNode = {
                    id,
                    title: sub.title.trim() || 'Sub-task',
                    body: sub.body,
                    status: 'draft',
                    role: sub.role || 'task',
                    parentId,
                    order: nextOrder++,
                    links: extractLinks(sub.body),
                  };
                  if (sub.acceptance?.trim()) card.acceptance = sub.acceptance.trim();
                  const deps = (sub.dependsOnTitles ?? [])
                    .map((t) => idByTitle.get(t.trim().toLowerCase()))
                    .filter((d): d is string => !!d && d !== id);
                  if (deps.length) card.dependsOn = [...new Set(deps)];
                  updatedCards[id] = touchCard(card, HUMAN_ACTOR, 'created', {
                    note: `Accepted ${source ? `${source} ` : ''}proposal for "${parent.title}"`,
                  });
                  lastCreatedId = id;
                }
                // Drop any dependency set that would form a cycle among the new cards.
                for (const cycle of findDependencyCycles({ ...context.doc, cards: updatedCards })) {
                  for (const id of cycle) {
                    if (created.some(([cid]) => cid === id) && updatedCards[id].dependsOn) {
                      const { dependsOn: _drop, ...rest } = updatedCards[id];
                      updatedCards[id] = rest as CardNode;
                    }
                  }
                }

                return {
                  doc: { ...context.doc, cards: updatedCards },
                  activeCardId: lastCreatedId,
                };
              })),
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
                      const { type: _type, ...patch } = event;
                      const next: CardDraft = { ...context.editingDraft };
                      for (const [key, value] of Object.entries(patch)) {
                        if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
                      }
                      return next;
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
            SPLIT_CARD: {
              target: 'navigating',
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'SPLIT_CARD' }>>(
                  'Split card',
                  ({ context, event }) => {
                    const draft = context.editingDraft;
                    if (!draft || draft.id === DOC_ROOT_ID || !context.doc.cards[draft.id]) return { editingDraft: null };
                    // Commit the title and other draft fields first, then split the body.
                    const committed = {
                      ...context.doc,
                      cards: {
                        ...context.doc.cards,
                        [draft.id]: { ...context.doc.cards[draft.id], title: draft.title.trim() || 'Untitled Card' },
                      },
                    };
                    const result = splitCard(committed, draft.id, draft.body, event.offset);
                    if (!result) return { editingDraft: null };
                    return { doc: result.doc, activeCardId: result.newId, editingDraft: null };
                  },
                  (context) => context.draftBase
                )
              ),
            },
            COMMIT_DRAFT: {
              target: 'navigating',
              actions: assign(recorded<Extract<WorkspaceEvent, { type: 'COMMIT_DRAFT' }>>('Edit card', ({ context }) => {
                const draft = context.editingDraft;
                if (!draft) return { editingDraft: null };

                if (draft.id === DOC_ROOT_ID) {
                  const newDocTitle = draft.title.trim() || context.doc.title || 'Untitled Document';
                  const doc: DocumentState = { ...context.doc, title: newDocTitle };
                  if (draft.body.trim()) doc.preamble = draft.body.trim();
                  else delete doc.preamble;
                  return {
                    doc,
                    editingDraft: null,
                    activeCardId: DOC_ROOT_ID,
                  };
                }

                const existingCard = context.doc.cards[draft.id];
                const oldTitle = existingCard ? existingCard.title : '';
                const newTitle = draft.title.trim() || 'Untitled Card';

                const newLinks = extractLinks(draft.body);

                const edited: CardNode = {
                  ...existingCard,
                  id: draft.id,
                  title: newTitle,
                  body: draft.body,
                  status: draft.status,
                  role: draft.role,
                  parentId: existingCard ? existingCard.parentId : null,
                  order: existingCard ? existingCard.order : 0,
                  links: newLinks,
                };
                if (!edited.role) delete edited.role;
                const setText = (key: 'acceptance' | 'outcome', value: string | undefined) => {
                  if (value?.trim()) edited[key] = value.trim();
                  else delete edited[key];
                };
                setText('acceptance', draft.acceptance ?? existingCard?.acceptance);
                setText('outcome', draft.outcome ?? existingCard?.outcome);
                const deps = (draft.dependsOn ?? existingCard?.dependsOn ?? []).filter(
                  (d, i, all) => d !== draft.id && context.doc.cards[d] && all.indexOf(d) === i
                );
                if (deps.length) edited.dependsOn = deps;
                else delete edited.dependsOn;
                if (
                  edited.dependsOn &&
                  findDependencyCycles({ ...context.doc, cards: { ...context.doc.cards, [draft.id]: edited } }).some(
                    (cycle) => cycle.includes(draft.id)
                  )
                ) {
                  // Keep the previous dependencies rather than saving a cycle.
                  if (existingCard?.dependsOn?.length) edited.dependsOn = existingCard.dependsOn;
                  else delete edited.dependsOn;
                }
                if (edited.status === 'done' || edited.status === 'blocked') {
                  delete edited.owner;
                  delete edited.claimExpiresAt;
                }
                const changes: string[] = [];
                if (!existingCard || existingCard.title !== newTitle) changes.push('title');
                if (!existingCard || existingCard.body !== draft.body) changes.push('body');
                if (existingCard && existingCard.status !== draft.status) {
                  changes.push(`status ${existingCard.status}→${draft.status}`);
                }
                if (existingCard && existingCard.role !== draft.role) changes.push('role');
                for (const key of ['acceptance', 'outcome'] as const) {
                  if (existingCard && (existingCard[key] ?? '') !== (edited[key] ?? '')) changes.push(key);
                }
                if (existingCard && (existingCard.dependsOn ?? []).join(',') !== (edited.dependsOn ?? []).join(',')) {
                  changes.push('dependencies');
                }
                const isCreation = draft.isNew || !existingCard?.rev;

                let updatedCards = {
                  ...context.doc.cards,
                  [draft.id]:
                    changes.length === 0 && !draft.isNew
                      ? edited
                      : touchCard(edited, HUMAN_ACTOR, draft.isNew && isCreation ? 'created' : `edited ${changes.join(', ')}`),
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
              }, (context) => context.draftBase)),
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
                    doc: context.draftBase ?? { ...context.doc, cards: updatedCards },
                    editingDraft: null,
                    draftBase: null,
                    activeCardId: remainingRoots[0]?.id || Object.keys(updatedCards)[0] || '',
                  };
                }
                return {
                  editingDraft: null,
                  draftBase: null,
                };
              }),
            },
            DELETE_CARD: {
              target: 'navigating',
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'DELETE_CARD' }>>('Delete card', ({ context, event }) =>
                  deleteCardFromContext(context, event.cardId)
                )
              ),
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
              actions: assign(
                recorded<Extract<WorkspaceEvent, { type: 'DELETE_CARD' }>>('Delete card', ({ context, event }) =>
                  deleteCardFromContext(context, event.cardId)
                )
              ),
            },
          },
        },
      },
    },
    documentSync: {
      initial: 'clean',
      states: {
        clean: {
          on: Object.fromEntries(DOCUMENT_EDITS.map((e) => [e, { target: 'dirty' }])),
        },
        dirty: {
          after: {
            300: {
              target: 'saving',
            },
          },
          on: Object.fromEntries(DOCUMENT_EDITS.map((e) => [e, { target: 'dirty', reenter: true }])),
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
