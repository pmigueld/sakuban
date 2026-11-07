import { CardNode, CardRole, CardStatus, DocumentState, CARD_ROLES, CARD_STATUSES } from '../src/types';
import { compileCardContextSlice, compileFullDocumentContextSlice } from '../src/lib/contextCompiler';
import {
  CardPatch,
  NewCardInput,
  SpecError,
  addChildCards,
  addNote,
  claimCard,
  completeCard,
  getBlockers,
  isClaimActive,
  isWorkable,
  listWorkable,
  orderedCards,
  releaseCard,
  summarizeProgress,
  updateCard,
} from '../src/lib/specOps';
import { SpecFile } from './fileStore';

/**
 * Operations shared by the CLI and the MCP server. Each returns plain data so callers can
 * render it as text or JSON. Mutations go through SpecFile.mutate (locked read-modify-write).
 */

export interface CardListing {
  id: string;
  title: string;
  status: CardStatus;
  role?: CardRole;
  depth: number;
  parentId: string | null;
  rev: number;
  owner?: string;
  claimExpiresAt?: string;
  dependsOn?: string[];
  blockedBy?: string[];
  workable: boolean;
}

export function listCards(
  doc: DocumentState,
  filter: { status?: CardStatus; owner?: string; workable?: boolean; under?: string } = {},
  now = new Date()
): CardListing[] {
  const depthOf = (c: CardNode) => {
    let d = 0;
    let p = c.parentId;
    const seen = new Set<string>();
    while (p && doc.cards[p] && !seen.has(p)) {
      seen.add(p);
      d++;
      p = doc.cards[p].parentId;
    }
    return d;
  };
  const isUnder = (c: CardNode, ancestor: string) => {
    let p: string | null = c.id;
    const seen = new Set<string>();
    while (p && doc.cards[p] && !seen.has(p)) {
      if (p === ancestor) return true;
      seen.add(p);
      p = doc.cards[p].parentId;
    }
    return false;
  };
  return orderedCards(doc)
    .filter((c) => !filter.status || c.status === filter.status)
    .filter((c) => !filter.owner || (isClaimActive(c, now) && c.owner === filter.owner))
    .filter((c) => !filter.workable || isWorkable(c, doc.cards, now))
    .filter((c) => !filter.under || isUnder(c, filter.under))
    .map((c) => {
      const blockers = getBlockers(c, doc.cards);
      const listing: CardListing = {
        id: c.id,
        title: c.title,
        status: c.status,
        depth: depthOf(c),
        parentId: c.parentId,
        rev: c.rev ?? 0,
        workable: isWorkable(c, doc.cards, now),
      };
      if (c.role) listing.role = c.role;
      if (isClaimActive(c, now)) {
        listing.owner = c.owner;
        listing.claimExpiresAt = c.claimExpiresAt;
      }
      if (c.dependsOn?.length) listing.dependsOn = c.dependsOn;
      if (blockers.length) listing.blockedBy = blockers;
      return listing;
    });
}

export function formatListing(rows: CardListing[]): string {
  if (rows.length === 0) return '(no matching cards)';
  return rows
    .map((r) => {
      const flags = [
        r.owner ? `@${r.owner}` : '',
        r.blockedBy ? `waits on ${r.blockedBy.join(',')}` : '',
        r.workable ? 'workable' : '',
      ].filter(Boolean);
      return `${'  '.repeat(r.depth)}${r.id}  [${r.status}${r.role ? `/${r.role}` : ''}] r${r.rev}  ${r.title}${
        flags.length ? `  (${flags.join('; ')})` : ''
      }`;
    })
    .join('\n');
}

export type SliceFormat = 'markdown' | 'xml';

export interface SliceExtras {
  linkDepth?: 1 | 2;
  siblingBodies?: boolean;
  childBodies?: boolean;
}

export function sliceFor(
  doc: DocumentState,
  id: string | 'all',
  format: SliceFormat,
  budgetTokens?: number,
  extras: SliceExtras = {}
): string {
  if (id === 'all') {
    const full = compileFullDocumentContextSlice(doc);
    return format === 'xml' ? full.xmlSlice : full.markdownSlice;
  }
  const slice = compileCardContextSlice(id, doc.cards, { preamble: doc.preamble, budgetTokens, ...extras });
  if (!slice) throw new SpecError('NOT_FOUND', `Card "${id}" does not exist.`);
  return format === 'xml' ? slice.xmlSlice : slice.markdownSlice;
}

export function cardDetail(doc: DocumentState, id: string) {
  const card = doc.cards[id];
  if (!card) throw new SpecError('NOT_FOUND', `Card "${id}" does not exist.`);
  return { ...card, blockedBy: getBlockers(card, doc.cards), workable: isWorkable(card, doc.cards) };
}

export function progress(doc: DocumentState) {
  const summary = summarizeProgress(doc);
  const claims = Object.values(doc.cards)
    .filter((c) => isClaimActive(c))
    .map((c) => ({ id: c.id, owner: c.owner!, until: c.claimExpiresAt }));
  return { title: doc.title, ...summary, claims };
}

export function formatProgress(p: ReturnType<typeof progress>): string {
  const statuses = CARD_STATUSES.map((s) => `${s}: ${p.byStatus[s]}`).join('  ');
  const lines = [`${p.title}`, `${p.total} cards  ·  ${statuses}`, `${p.workable} workable now  ·  ${p.claimed} claimed`];
  for (const c of p.claims) lines.push(`  ${c.id} claimed by ${c.owner} until ${c.until ?? 'released'}`);
  return lines.join('\n');
}

export function parseStatus(value: string | undefined): CardStatus | undefined {
  if (value === undefined) return undefined;
  if (!(CARD_STATUSES as readonly string[]).includes(value)) {
    throw new SpecError('INVALID', `Unknown status "${value}". Use one of: ${CARD_STATUSES.join(', ')}.`);
  }
  return value as CardStatus;
}

export function parseRole(value: string | undefined): CardRole | undefined {
  if (value === undefined) return undefined;
  if (!(CARD_ROLES as readonly string[]).includes(value)) {
    throw new SpecError('INVALID', `Unknown role "${value}". Use one of: ${CARD_ROLES.join(', ')}.`);
  }
  return value as CardRole;
}

/** Mutating operations, each a locked read-modify-write on the spec file. */
export const mutations = {
  claim: (file: SpecFile, id: string, actor: string, ttlMinutes?: number) =>
    file.mutate((doc) => {
      const next = claimCard(doc, id, actor, { ttlMinutes });
      return { doc: next, result: next.cards[id] };
    }),

  claimNext: (file: SpecFile, actor: string, ttlMinutes?: number, under?: string) =>
    file.mutate((doc) => {
      const candidates = under ? listCards(doc, { workable: true, under }).map((r) => doc.cards[r.id]) : listWorkable(doc);
      const target = candidates[0];
      if (!target) return { doc, result: null as CardNode | null };
      const next = claimCard(doc, target.id, actor, { ttlMinutes });
      return { doc: next, result: next.cards[target.id] as CardNode | null };
    }),

  release: (file: SpecFile, id: string, actor: string, status?: CardStatus, note?: string) =>
    file.mutate((doc) => {
      const next = releaseCard(doc, id, actor, { status, note });
      return { doc: next, result: next.cards[id] };
    }),

  update: (file: SpecFile, id: string, actor: string, patch: CardPatch, expectedRev?: number, note?: string, force?: boolean) =>
    file.mutate((doc) => {
      const next = updateCard(doc, id, actor, patch, { expectedRev, note, force });
      return { doc: next, result: next.cards[id] };
    }),

  complete: (file: SpecFile, id: string, actor: string, outcome: string, expectedRev?: number) =>
    file.mutate((doc) => {
      const next = completeCard(doc, id, actor, outcome, { expectedRev });
      return { doc: next, result: next.cards[id] };
    }),

  note: (file: SpecFile, id: string, actor: string, note: string) =>
    file.mutate((doc) => {
      const next = addNote(doc, id, actor, note);
      return { doc: next, result: next.cards[id] };
    }),

  add: (file: SpecFile, parentId: string | null, actor: string, cards: NewCardInput[], note?: string) =>
    file.mutate((doc) => {
      const { doc: next, ids } = addChildCards(doc, parentId, actor, cards, { note });
      return { doc: next, result: ids.map((id) => next.cards[id]) };
    }),
};

export { newSpecMarkdown } from '../src/lib/templates';
