import { CardLogEntry, CardNode, CardRole, CardStatus, DocumentState, CARD_ROLES, CARD_STATUSES } from '../types';
import { extractLinks, generateSlug, updateLinkedTitles } from './markdownEngine';

/**
 * Pure, runtime-agnostic operations on a spec document.
 *
 * Every mutating operation returns a new DocumentState and records who did what in the
 * card's log, bumps its revision and timestamp. The same functions back the desktop app,
 * the `sakuban` CLI and the MCP server so humans and agents follow identical rules.
 */

export const HUMAN_ACTOR = 'human';
export const DEFAULT_CLAIM_MINUTES = 30;
/** Consecutive identical log entries from one actor within this window are coalesced. */
const LOG_COALESCE_MS = 10 * 60 * 1000;

export type SpecErrorCode =
  | 'NOT_FOUND'
  | 'STALE_REVISION'
  | 'CLAIMED_BY_OTHER'
  | 'BLOCKED'
  | 'INVALID'
  | 'OUTCOME_REQUIRED';

export class SpecError extends Error {
  constructor(public code: SpecErrorCode, message: string) {
    super(message);
    this.name = 'SpecError';
  }
}

export interface OpOptions {
  now?: Date;
  note?: string;
}

function iso(now?: Date): string {
  return (now ?? new Date()).toISOString();
}

function requireCard(doc: DocumentState, id: string): CardNode {
  const card = doc.cards[id];
  if (!card) throw new SpecError('NOT_FOUND', `Card "${id}" does not exist.`);
  return card;
}

function withCard(doc: DocumentState, card: CardNode): DocumentState {
  return { ...doc, cards: { ...doc.cards, [card.id]: card } };
}

/** Appends a log entry, coalescing repeats of the same action by the same actor. */
export function appendLogEntry(log: CardLogEntry[] | undefined, entry: CardLogEntry): CardLogEntry[] {
  const entries = log ? [...log] : [];
  const last = entries[entries.length - 1];
  if (
    last &&
    !entry.note &&
    !last.note &&
    last.actor === entry.actor &&
    last.action === entry.action &&
    Date.parse(entry.at) - Date.parse(last.at) < LOG_COALESCE_MS
  ) {
    entries[entries.length - 1] = { ...last, at: entry.at };
    return entries;
  }
  entries.push(entry);
  return entries;
}

/** Marks a card as written: bumps rev, sets updatedAt and records a log entry. */
export function touchCard(card: CardNode, actor: string, action: string, opts: OpOptions = {}): CardNode {
  const at = iso(opts.now);
  return {
    ...card,
    rev: (card.rev ?? 0) + 1,
    updatedAt: at,
    log: appendLogEntry(card.log, { at, actor, action, ...(opts.note ? { note: opts.note } : {}) }),
  };
}

export function isClaimActive(card: CardNode, now: Date = new Date()): boolean {
  if (!card.owner) return false;
  if (!card.claimExpiresAt) return true;
  const expires = Date.parse(card.claimExpiresAt);
  return Number.isNaN(expires) || expires > now.getTime();
}

/** Dependencies that are not yet `done` (missing dependencies count as blockers). */
export function getBlockers(card: CardNode, cards: Record<string, CardNode>): string[] {
  return (card.dependsOn ?? []).filter((dep) => cards[dep]?.status !== 'done');
}

export function getChildCards(parentId: string | null, cards: Record<string, CardNode>): CardNode[] {
  return Object.values(cards)
    .filter((c) => c.parentId === parentId)
    .sort((a, b) => a.order - b.order);
}

/**
 * A card is workable when it is `ready`, has no unfinished dependencies, no children still
 * open (parents are finished by finishing their children), and nobody holds an active claim.
 */
export function isWorkable(card: CardNode, cards: Record<string, CardNode>, now: Date = new Date()): boolean {
  if (card.status !== 'ready') return false;
  if (getBlockers(card, cards).length > 0) return false;
  if (isClaimActive(card, now)) return false;
  return !getChildCards(card.id, cards).some((c) => c.status !== 'done');
}

export function listWorkable(doc: DocumentState, now: Date = new Date()): CardNode[] {
  return orderedCards(doc).filter((c) => isWorkable(c, doc.cards, now));
}

/** Cards in document (depth-first) order. */
export function orderedCards(doc: DocumentState): CardNode[] {
  const out: CardNode[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null) => {
    for (const c of getChildCards(parentId, doc.cards)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      walk(c.id);
    }
  };
  walk(null);
  return out;
}

/** Outline numbers ("1", "1.2", "1.2.3") for every card, in document order. */
export function cardNumbers(cards: Record<string, CardNode>): Record<string, string> {
  const numbers: Record<string, string> = {};
  const walk = (parentId: string | null, prefix: string) => {
    getChildCards(parentId, cards).forEach((c, i) => {
      if (numbers[c.id]) return;
      numbers[c.id] = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      walk(c.id, numbers[c.id]);
    });
  };
  walk(null, '');
  return numbers;
}

function assertRevision(card: CardNode, expectedRev?: number) {
  if (expectedRev !== undefined && (card.rev ?? 0) !== expectedRev) {
    throw new SpecError(
      'STALE_REVISION',
      `Card "${card.id}" is at revision ${card.rev ?? 0}, expected ${expectedRev}. Re-read the slice and retry.`
    );
  }
}

function assertNotClaimedByOther(card: CardNode, actor: string, now: Date) {
  if (isClaimActive(card, now) && card.owner !== actor) {
    throw new SpecError(
      'CLAIMED_BY_OTHER',
      `Card "${card.id}" is claimed by "${card.owner}" until ${card.claimExpiresAt ?? 'released'}.`
    );
  }
}

/** Returns each dependency cycle once, as a list of card IDs ending where it started. */
export function findDependencyCycles(doc: DocumentState): string[][] {
  const cycles: string[][] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];

  const visit = (id: string) => {
    state.set(id, 'visiting');
    stack.push(id);
    for (const dep of doc.cards[id]?.dependsOn ?? []) {
      if (!doc.cards[dep]) continue;
      const s = state.get(dep);
      if (s === 'visiting') cycles.push([...stack.slice(stack.indexOf(dep)), dep]);
      else if (!s) visit(dep);
    }
    stack.pop();
    state.set(id, 'done');
  };

  for (const id of Object.keys(doc.cards).sort()) if (!state.has(id)) visit(id);
  return cycles;
}

export interface ClaimOptions extends OpOptions {
  ttlMinutes?: number;
}

/** Claims a card for an actor and moves it to in-progress. Re-claiming extends the lease. */
export function claimCard(doc: DocumentState, id: string, actor: string, opts: ClaimOptions = {}): DocumentState {
  const now = opts.now ?? new Date();
  const card = requireCard(doc, id);
  assertNotClaimedByOther(card, actor, now);
  if (card.status === 'done') throw new SpecError('INVALID', `Card "${id}" is already done.`);
  const blockers = getBlockers(card, doc.cards);
  if (blockers.length) {
    throw new SpecError('BLOCKED', `Card "${id}" is waiting on: ${blockers.join(', ')}.`);
  }
  const ttl = opts.ttlMinutes ?? DEFAULT_CLAIM_MINUTES;
  const renewing = card.owner === actor && isClaimActive(card, now);
  const claimed: CardNode = {
    ...card,
    owner: actor,
    claimExpiresAt: new Date(now.getTime() + ttl * 60_000).toISOString(),
    status: 'in-progress',
  };
  return withCard(doc, touchCard(claimed, actor, renewing ? 'renewed claim' : 'claimed', { ...opts, now }));
}

/** Releases a claim, optionally setting a new status (defaults to `ready`). */
export function releaseCard(
  doc: DocumentState,
  id: string,
  actor: string,
  opts: OpOptions & { status?: CardStatus; force?: boolean } = {}
): DocumentState {
  const now = opts.now ?? new Date();
  const card = requireCard(doc, id);
  if (!opts.force) assertNotClaimedByOther(card, actor, now);
  const status = opts.status ?? (card.status === 'in-progress' ? 'ready' : card.status);
  const released: CardNode = { ...card, status };
  delete released.owner;
  delete released.claimExpiresAt;
  return withCard(doc, touchCard(released, actor, `released (${status})`, { ...opts, now }));
}

export interface CardPatch {
  title?: string;
  body?: string;
  status?: CardStatus;
  role?: CardRole | null;
  acceptance?: string | null;
  outcome?: string | null;
  dependsOn?: string[] | null;
}

export interface UpdateOptions extends OpOptions {
  expectedRev?: number;
  force?: boolean;
}

/** Applies a field patch with optimistic-concurrency and claim checks. */
export function updateCard(
  doc: DocumentState,
  id: string,
  actor: string,
  patch: CardPatch,
  opts: UpdateOptions = {}
): DocumentState {
  const now = opts.now ?? new Date();
  const card = requireCard(doc, id);
  assertRevision(card, opts.expectedRev);
  if (!opts.force) assertNotClaimedByOther(card, actor, now);

  if (patch.status !== undefined && !CARD_STATUSES.includes(patch.status)) {
    throw new SpecError('INVALID', `Unknown status "${patch.status}".`);
  }
  if (patch.role && !CARD_ROLES.includes(patch.role)) {
    throw new SpecError('INVALID', `Unknown role "${patch.role}".`);
  }
  if (patch.dependsOn) {
    const missing = patch.dependsOn.filter((d) => !doc.cards[d]);
    if (missing.length) throw new SpecError('INVALID', `Unknown dependencies: ${missing.join(', ')}.`);
    if (patch.dependsOn.includes(id)) throw new SpecError('INVALID', 'A card cannot depend on itself.');
  }

  const next: CardNode = { ...card };
  const changed: string[] = [];
  if (patch.title !== undefined && patch.title.trim() && patch.title.trim() !== card.title) {
    next.title = patch.title.trim();
    changed.push('title');
  }
  if (patch.body !== undefined && patch.body !== card.body) {
    next.body = patch.body;
    next.links = extractLinks(patch.body);
    changed.push('body');
  }
  if (patch.status !== undefined && patch.status !== card.status) {
    if (patch.status === 'done' && !(patch.outcome ?? card.outcome)?.trim()) {
      throw new SpecError('OUTCOME_REQUIRED', `Write an outcome summary before marking "${id}" done.`);
    }
    next.status = patch.status;
    changed.push(`status ${card.status}→${patch.status}`);
  }
  const setOptional = <K extends 'role' | 'acceptance' | 'outcome'>(key: K, value: CardNode[K] | null | undefined) => {
    if (value === undefined || value === card[key]) return;
    if (value === null) delete next[key];
    else next[key] = value;
    changed.push(key);
  };
  setOptional('role', patch.role);
  setOptional('acceptance', patch.acceptance);
  setOptional('outcome', patch.outcome);
  if (patch.dependsOn !== undefined) {
    const deps = patch.dependsOn ?? [];
    if (deps.join(',') !== (card.dependsOn ?? []).join(',')) {
      if (deps.length) next.dependsOn = [...deps];
      else delete next.dependsOn;
      changed.push('dependencies');
    }
  }
  if (next.status === 'done' || next.status === 'blocked') {
    delete next.owner;
    delete next.claimExpiresAt;
  }

  if (changed.length === 0) return doc;
  let cards = { ...doc.cards, [id]: touchCard(next, actor, `edited ${changed.join(', ')}`, { ...opts, now }) };
  if (changed.includes('dependencies')) {
    const cycle = findDependencyCycles({ ...doc, cards }).find((c) => c.includes(id));
    if (cycle) throw new SpecError('INVALID', `That would create a dependency cycle: ${cycle.join(' → ')}.`);
  }
  if (next.title !== card.title) cards = updateLinkedTitles(cards, id, next.title);
  return { ...doc, cards };
}

/** Marks a card done with a required outcome summary and releases any claim. */
export function completeCard(
  doc: DocumentState,
  id: string,
  actor: string,
  outcome: string,
  opts: UpdateOptions = {}
): DocumentState {
  if (!outcome.trim()) throw new SpecError('OUTCOME_REQUIRED', 'An outcome summary is required.');
  return updateCard(doc, id, actor, { status: 'done', outcome: outcome.trim() }, opts);
}

/** Adds a free-form note (decision, finding, question) to a card's log. */
export function addNote(doc: DocumentState, id: string, actor: string, note: string, opts: OpOptions = {}): DocumentState {
  if (!note.trim()) throw new SpecError('INVALID', 'Note text is required.');
  const card = requireCard(doc, id);
  return withCard(doc, touchCard(card, actor, 'noted', { ...opts, note: note.trim() }));
}

export interface NewCardInput {
  title: string;
  body?: string;
  role?: CardRole;
  status?: CardStatus;
  acceptance?: string;
  dependsOn?: string[];
}

/** Appends child cards under a parent (or at the root when parentId is null). */
export function addChildCards(
  doc: DocumentState,
  parentId: string | null,
  actor: string,
  children: NewCardInput[],
  opts: OpOptions = {}
): { doc: DocumentState; ids: string[] } {
  if (parentId !== null) requireCard(doc, parentId);
  const existing = new Set(Object.keys(doc.cards));
  let order = getChildCards(parentId, doc.cards).length;
  const cards = { ...doc.cards };
  const ids: string[] = [];
  for (const child of children) {
    if (!child.title?.trim()) throw new SpecError('INVALID', 'Every new card needs a title.');
    const id = generateSlug(child.title, existing);
    const body = child.body ?? '';
    const card: CardNode = {
      id,
      title: child.title.trim(),
      body,
      status: child.status ?? 'draft',
      parentId,
      order: order++,
      links: extractLinks(body),
    };
    if (child.role) card.role = child.role;
    else if (doc.mode === 'agentic') card.role = 'task';
    if (child.acceptance) card.acceptance = child.acceptance;
    if (child.dependsOn?.length) card.dependsOn = child.dependsOn;
    cards[id] = touchCard(card, actor, 'created', opts);
    ids.push(id);
  }
  // Validate dependencies after creation so siblings may depend on each other.
  for (const id of ids) {
    const missing = (cards[id].dependsOn ?? []).filter((d) => !cards[d]);
    if (missing.length) throw new SpecError('INVALID', `Unknown dependencies for "${id}": ${missing.join(', ')}.`);
  }
  const cycle = findDependencyCycles({ ...doc, cards }).find((c) => c.some((id) => ids.includes(id)));
  if (cycle) throw new SpecError('INVALID', `New cards would create a dependency cycle: ${cycle.join(' → ')}.`);
  return { doc: { ...doc, cards }, ids };
}

/** Releases claims whose lease has expired. Returns the same object when nothing changed. */
export function expireClaims(doc: DocumentState, now: Date = new Date()): DocumentState {
  let cards: Record<string, CardNode> | null = null;
  for (const card of Object.values(doc.cards)) {
    if (card.owner && !isClaimActive(card, now)) {
      cards ??= { ...doc.cards };
      const next: CardNode = { ...card, status: card.status === 'in-progress' ? 'ready' : card.status };
      delete next.owner;
      delete next.claimExpiresAt;
      cards[card.id] = touchCard(next, 'system', `claim by ${card.owner} expired`, { now });
    }
  }
  return cards ? { ...doc, cards } : doc;
}

export interface ProgressSummary {
  total: number;
  byStatus: Record<CardStatus, number>;
  workable: number;
  claimed: number;
}

export function summarizeProgress(doc: DocumentState, now: Date = new Date()): ProgressSummary {
  const byStatus = Object.fromEntries(CARD_STATUSES.map((s) => [s, 0])) as Record<CardStatus, number>;
  let workable = 0;
  let claimed = 0;
  for (const card of Object.values(doc.cards)) {
    byStatus[card.status]++;
    if (isWorkable(card, doc.cards, now)) workable++;
    if (isClaimActive(card, now)) claimed++;
  }
  return { total: Object.keys(doc.cards).length, byStatus, workable, claimed };
}

// ---------------------------------------------------------------------------
// Three-way merge
// ---------------------------------------------------------------------------

export interface MergeResult {
  doc: DocumentState;
  /** Human-readable descriptions of edits where both sides changed the same field. */
  conflicts: string[];
}

const MERGE_FIELDS = [
  'title',
  'body',
  'status',
  'role',
  'parentId',
  'order',
  'owner',
  'claimExpiresAt',
  'dependsOn',
  'acceptance',
  'outcome',
] as const;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function mergeLogs(...logs: (CardLogEntry[] | undefined)[]): CardLogEntry[] | undefined {
  const seen = new Map<string, CardLogEntry>();
  for (const log of logs) {
    for (const e of log ?? []) seen.set(`${e.at}|${e.actor}|${e.action}|${e.note ?? ''}`, e);
  }
  const merged = [...seen.values()].sort((a, b) => a.at.localeCompare(b.at));
  return merged.length ? merged : undefined;
}

function maxIso(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/**
 * Field-level three-way merge between the version both sides started from (`base`),
 * the local edits (`mine`) and what is now on disk (`theirs`). Non-overlapping edits are
 * combined; when both sides changed the same field, `mine` wins and a conflict is reported.
 * Deleting a card that the other side edited keeps the edited card.
 */
export function mergeDocuments(base: DocumentState, mine: DocumentState, theirs: DocumentState): MergeResult {
  const conflicts: string[] = [];
  const pick = <T>(label: string, b: T, m: T, t: T): T => {
    if (same(m, b)) return t;
    if (same(t, b) || same(m, t)) return m;
    conflicts.push(label);
    return m;
  };

  const doc: DocumentState = {
    title: pick('document title', base.title, mine.title, theirs.title),
    mode: pick('document mode', base.mode, mine.mode, theirs.mode),
    cards: {},
  };
  const preamble = pick('document preamble', base.preamble, mine.preamble, theirs.preamble);
  if (preamble) doc.preamble = preamble;
  const extra = pick('frontmatter', base.frontmatterExtra, mine.frontmatterExtra, theirs.frontmatterExtra);
  if (extra?.length) doc.frontmatterExtra = extra;

  const ids = new Set([...Object.keys(base.cards), ...Object.keys(mine.cards), ...Object.keys(theirs.cards)]);
  for (const id of ids) {
    const b = base.cards[id];
    const m = mine.cards[id];
    const t = theirs.cards[id];

    if (!m && !t) continue;
    if (!m || !t) {
      const present = (m ?? t)!;
      if (!b) {
        doc.cards[id] = present; // added on one side
      } else if (!same(stripMeta(present), stripMeta(b))) {
        doc.cards[id] = present; // deleted on one side, edited on the other: keep the edit
        conflicts.push(`card "${id}" was deleted on one side and edited on the other; kept the edited card`);
      }
      continue;
    }

    const merged: CardNode = { ...t };
    for (const field of MERGE_FIELDS) {
      const value = pick(`card "${id}" ${field}`, b?.[field], m[field], t[field]);
      if (value === undefined || value === null) {
        if (field === 'parentId') merged.parentId = null;
        else delete (merged as unknown as Record<string, unknown>)[field];
      } else {
        (merged as unknown as Record<string, unknown>)[field] = value;
      }
    }
    merged.links = extractLinks(merged.body);
    const bothChanged = b && !same(stripMeta(m), stripMeta(b)) && !same(stripMeta(t), stripMeta(b));
    if (m.rev !== undefined || t.rev !== undefined || bothChanged) {
      merged.rev = Math.max(m.rev ?? 0, t.rev ?? 0) + (bothChanged ? 1 : 0);
    }
    const updatedAt = maxIso(m.updatedAt, t.updatedAt);
    if (updatedAt) merged.updatedAt = updatedAt;
    const log = mergeLogs(t.log, m.log);
    if (log) merged.log = log;
    else delete merged.log;
    doc.cards[id] = merged;
  }

  // Re-home cards whose parent no longer exists.
  for (const card of Object.values(doc.cards)) {
    if (card.parentId && !doc.cards[card.parentId]) doc.cards[card.id] = { ...card, parentId: null };
  }

  return { doc, conflicts };
}

function stripMeta(card: CardNode): Partial<CardNode> {
  const { rev: _rev, updatedAt: _u, log: _l, links: _k, ...rest } = card;
  return rest;
}
