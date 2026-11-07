import { CARD_ROLES, CARD_STATUSES, CardNode, DocumentState } from '../types';
import { cardNumbers, isClaimActive, orderedCards } from './specOps';

/**
 * Full-text search over a spec. Shared by the app (sidebar + command palette), the CLI and
 * the MCP server.
 *
 * Query syntax: whitespace-separated terms, all of which must match somewhere in a card
 * (title, id, body, acceptance, outcome or log notes). "Quoted phrases" match exactly.
 * Filters narrow the results: status:<status>, role:<role>, owner:<agent> (active claims only).
 * An outline number ("2.1") matches that card and its descendants; "#id" matches an exact id.
 */

export type SearchField = 'title' | 'id' | 'body' | 'acceptance' | 'outcome' | 'log';

export interface SearchSnippet {
  field: SearchField;
  before: string;
  match: string;
  after: string;
}

export interface SearchResult {
  card: CardNode;
  /** Outline number, e.g. "2.1.3". */
  number: string;
  score: number;
  snippets: SearchSnippet[];
}

export interface ParsedQuery {
  /** Text terms (these are also what gets highlighted). */
  terms: string[];
  /** Exact card ids from `#id` tokens. */
  ids?: string[];
  /** Outline numbers such as "2.1". */
  sections?: string[];
  status?: string;
  role?: string;
  owner?: string;
}

const FIELD_WEIGHT: Record<SearchField, number> = { title: 6, id: 4, body: 2, acceptance: 1.5, outcome: 1.5, log: 1 };
const SNIPPET_CONTEXT = 48;

export function parseQuery(query: string): ParsedQuery {
  const parsed: ParsedQuery = { terms: [] };
  const tokens = query.match(/"[^"]*"|\S+/g) ?? [];
  for (const token of tokens) {
    const filter = token.match(/^(status|role|owner):(.+)$/i);
    if (filter) {
      const key = filter[1].toLowerCase() as 'status' | 'role' | 'owner';
      parsed[key] = filter[2].toLowerCase();
      continue;
    }
    if (/^#[\w-]+$/.test(token)) {
      (parsed.ids ??= []).push(token.slice(1).toLowerCase());
      continue;
    }
    const section = token.match(/^(\d+(?:\.\d+)*)\.?$/)?.[1];
    if (section) {
      (parsed.sections ??= []).push(section);
      continue;
    }
    const term = token.replace(/^"|"$/g, '').trim().toLowerCase();
    if (term) parsed.terms.push(term);
  }
  return parsed;
}

function fieldsOf(card: CardNode): Array<[SearchField, string]> {
  const fields: Array<[SearchField, string]> = [
    ['title', card.title],
    ['id', card.id],
    ['body', card.body],
  ];
  if (card.acceptance) fields.push(['acceptance', card.acceptance]);
  if (card.outcome) fields.push(['outcome', card.outcome]);
  const notes = (card.log ?? []).map((e) => [e.action, e.note].filter(Boolean).join(': ')).join('\n');
  if (notes) fields.push(['log', notes]);
  return fields;
}

function snippetFor(field: SearchField, text: string, index: number, length: number): SearchSnippet {
  const start = Math.max(0, index - SNIPPET_CONTEXT);
  const end = Math.min(text.length, index + length + SNIPPET_CONTEXT);
  // Snippets are shown as plain text: drop Markdown syntax that would read as noise.
  const clean = (s: string) =>
    s
      .replace(/\[\[#[\w-]+\|([^\]]+)\]\]/g, '$1')
      .replace(/\[\[#([\w-]+)\]\]/g, '$1')
      .replace(/\*\*|`|^#+\s*/gm, '')
      .replace(/\s*\|\s*/g, ' · ')
      .replace(/\s+/g, ' ');
  return {
    field,
    before: (start > 0 ? '…' : '') + clean(text.slice(start, index)).trimStart(),
    match: text.slice(index, index + length),
    after: clean(text.slice(index + length, end)).trimEnd() + (end < text.length ? '…' : ''),
  };
}

export function searchDocument(doc: DocumentState, query: string, limit = 50, now: Date = new Date()): SearchResult[] {
  const parsed = parseQuery(query);
  if (!parsed.terms.length && !parsed.ids && !parsed.sections && !parsed.status && !parsed.role && !parsed.owner) return [];
  if (parsed.status && !(CARD_STATUSES as readonly string[]).includes(parsed.status)) return [];
  if (parsed.role && !(CARD_ROLES as readonly string[]).includes(parsed.role)) return [];

  const numbers = cardNumbers(doc.cards);
  const results: SearchResult[] = [];
  for (const card of orderedCards(doc)) {
    if (parsed.status && card.status !== parsed.status) continue;
    if (parsed.role && card.role !== parsed.role) continue;
    if (parsed.owner && !(isClaimActive(card, now) && card.owner?.toLowerCase() === parsed.owner)) continue;

    const number = numbers[card.id] ?? '';
    if (parsed.ids && !parsed.ids.every((id) => card.id.toLowerCase() === id)) continue;
    if (parsed.sections && !parsed.sections.every((sec) => number === sec || number.startsWith(`${sec}.`))) continue;

    const fields = fieldsOf(card).map(([field, text]) => [field, text, text.toLowerCase()] as const);
    let score = 0;
    const snippets: SearchSnippet[] = [];
    let allFound = true;
    for (const term of parsed.terms) {
      let found = false;
      for (const [field, text, lower] of fields) {
        const index = lower.indexOf(term);
        if (index === -1) continue;
        found = true;
        const wordStart = index === 0 || /\W/.test(lower[index - 1]);
        score += FIELD_WEIGHT[field] * (wordStart ? 1.5 : 1);
        if (field === 'title' && lower === term) score += 10;
        if (field !== 'id' && snippets.length < 3 && !snippets.some((s) => s.field === field)) {
          snippets.push(snippetFor(field, text, index, term.length));
        }
      }
      if (!found) {
        allFound = false;
        break;
      }
    }
    if (!allFound) continue;
    if (parsed.terms.length === 0) score = 1;
    if (parsed.ids) score += 40;
    // An exact section ranks above its descendants, shallower descendants above deeper ones.
    for (const sec of parsed.sections ?? []) score += number === sec ? 40 : 20 / number.split('.').length;
    results.push({ card, number, score, snippets });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Splits text into plain and highlighted segments for every query term. */
export function highlightSegments(text: string, terms: string[]): Array<{ text: string; hit: boolean }> {
  const needles = terms.filter(Boolean).map((t) => t.toLowerCase());
  if (needles.length === 0 || !text) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const segments: Array<{ text: string; hit: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    let next = -1;
    let len = 0;
    for (const n of needles) {
      const idx = lower.indexOf(n, i);
      if (idx !== -1 && (next === -1 || idx < next || (idx === next && n.length > len))) {
        next = idx;
        len = n.length;
      }
    }
    if (next === -1) {
      segments.push({ text: text.slice(i), hit: false });
      break;
    }
    if (next > i) segments.push({ text: text.slice(i, next), hit: false });
    segments.push({ text: text.slice(next, next + len), hit: true });
    i = next + len;
  }
  return segments;
}
