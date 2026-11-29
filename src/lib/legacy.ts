import { hashText } from '../core';

export const LEGACY_KEY = 'sakuban_document_v1';
export const LEGACY_HANDLED_KEY = 'sakuban_legacy_handled';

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

export function legacyToMarkdown(doc: LegacyDocument): string {
  const children = new Map<string, LegacyCard[]>();
  for (const card of Object.values(doc.cards)) {
    const key = card.parentId && Object.hasOwn(doc.cards, card.parentId) ? card.parentId : '';
    children.set(key, [...(children.get(key) ?? []), card]);
  }
  const byOrder = (a: LegacyCard, b: LegacyCard) => (a.order ?? 0) - (b.order ?? 0);
  for (const list of children.values()) list.sort(byOrder);

  const lines: string[] = [`# ${doc.title}`, ''];
  const seen = new Set<string>();
  const emit = (card: LegacyCard, depth: number) => {
    seen.add(card.id);
    const attrs = [`card:id="${card.id}"`];
    if (card.status) attrs.push(`status="${card.status}"`);
    if (card.role) attrs.push(`role="${card.role}"`);
    lines.push(`${'#'.repeat(Math.min(depth, 6))} ${card.title.trim() || 'Untitled'} <!-- ${attrs.join(' ')} -->`, '');
    if (card.body.trim()) lines.push(card.body.trim(), '');
  };
  const walk = (parent: string, depth: number) => {
    for (const card of children.get(parent) ?? []) {
      if (seen.has(card.id)) continue;
      emit(card, depth);
      walk(card.id, depth + 1);
    }
  };
  walk('', 2);
  for (const card of Object.values(doc.cards).sort(byOrder)) {
    if (seen.has(card.id)) continue;
    emit(card, 2);
    walk(card.id, 3);
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function pendingLegacy(storage: Pick<Storage, 'getItem'>): LegacyDocument | null {
  try {
    if (storage.getItem(LEGACY_HANDLED_KEY)) return null;
    return parseLegacy(storage.getItem(LEGACY_KEY));
  } catch {
    return null;
  }
}
