/**
 * The first version of Sakuban kept a single document of cards in the browser's local storage.
 * This reads that document so it can be carried into the workspace as a chapter instead of being
 * stranded in one browser.
 */
import { hashText } from '../core';

export const LEGACY_KEY = 'sakuban_document_v1';
export const LEGACY_HANDLED_KEY = 'sakuban_legacy_handled';

/** Fingerprint of the sample document the old app wrote on first start. That one is not worth importing. */
const SAMPLE_FINGERPRINT = '0cdb80074f5c21ab';

interface LegacyCard {
  id: string;
  title: string;
  body: string;
  status?: string;
  role?: string;
  parentId: string | null;
  order: number;
}

export interface LegacyDocument {
  title: string;
  cards: Record<string, LegacyCard>;
}

function isCard(value: unknown): value is LegacyCard {
  if (!value || typeof value !== 'object') return false;
  const card = value as Record<string, unknown>;
  return typeof card.id === 'string' && typeof card.title === 'string' && typeof card.body === 'string';
}

/** Parses the stored value. Returns null when there is nothing usable, or only the old sample. */
export function parseLegacy(raw: string | null): LegacyDocument | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { title, cards } = parsed as { title?: unknown; cards?: unknown };
  if (!cards || typeof cards !== 'object') return null;
  const valid = Object.values(cards as Record<string, unknown>).filter(isCard);
  if (valid.length === 0) return null;
  const doc: LegacyDocument = {
    title: typeof title === 'string' && title.trim() ? title.trim() : 'Imported document',
    cards: Object.fromEntries(valid.map((card) => [card.id, card])),
  };
  return fingerprint(doc) === SAMPLE_FINGERPRINT ? null : doc;
}

function fingerprint(doc: LegacyDocument): string {
  const cards = Object.values(doc.cards).sort((a, b) => a.id.localeCompare(b.id));
  return hashText(JSON.stringify([doc.title, cards.map((c) => [c.id, c.title, c.body, c.status, c.parentId ?? null, c.order])]));
}

/**
 * Writes the cards out as one chapter: the document title as the top heading and each card as a
 * section beneath it, depth first, keeping its id, status and role in a marker and its links as written.
 */
export function legacyToMarkdown(doc: LegacyDocument): string {
  const children = new Map<string, LegacyCard[]>();
  for (const card of Object.values(doc.cards)) {
    const key = card.parentId && doc.cards[card.parentId] ? card.parentId : '';
    children.set(key, [...(children.get(key) ?? []), card]);
  }
  for (const list of children.values()) list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const lines: string[] = [`# ${doc.title}`, ''];
  const seen = new Set<string>();
  const walk = (parent: string, depth: number) => {
    for (const card of children.get(parent) ?? []) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      const attrs = [`card:id="${card.id}"`];
      if (card.status) attrs.push(`status="${card.status}"`);
      if (card.role) attrs.push(`role="${card.role}"`);
      lines.push(`${'#'.repeat(Math.min(depth, 6))} ${card.title.trim() || 'Untitled'} <!-- ${attrs.join(' ')} -->`, '');
      if (card.body.trim()) lines.push(card.body.trim(), '');
      walk(card.id, depth + 1);
    }
  };
  walk('', 2);
  return `${lines.join('\n').trimEnd()}\n`;
}

/** The old document waiting in this browser, if there is one that has not been dealt with. */
export function pendingLegacy(storage: Pick<Storage, 'getItem'>): LegacyDocument | null {
  try {
    if (storage.getItem(LEGACY_HANDLED_KEY)) return null;
    return parseLegacy(storage.getItem(LEGACY_KEY));
  } catch {
    return null;
  }
}
