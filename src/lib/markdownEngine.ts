import {
  CARD_ROLES,
  CARD_STATUSES,
  CardLogEntry,
  CardNode,
  CardRole,
  CardStatus,
  DocumentMode,
  DocumentState,
} from '../types';

export const LINK_REGEX = /\[\[#([a-zA-Z0-9_-]+)(?:\|([^\]]+))?\]\]/g;

export function generateSlug(text: string, existingIds: Set<string>): string {
  let slug = text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!slug) {
    slug = 'card';
  }

  let finalId = slug;
  let counter = 1;
  while (existingIds.has(finalId)) {
    finalId = `${slug}-${counter}`;
    counter++;
  }
  existingIds.add(finalId);
  return finalId;
}

export function extractLinks(body: string): string[] {
  const links: string[] = [];
  const matches = body.matchAll(LINK_REGEX);
  for (const match of matches) {
    const targetId = match[1];
    if (targetId && !links.includes(targetId)) {
      links.push(targetId);
    }
  }
  return links;
}

/**
 * Computes all incoming backlinks for cards.
 * Returns a mapping of cardId -> array of cardIds that reference it.
 */
export function computeBacklinks(cards: Record<string, CardNode>): Record<string, string[]> {
  const backlinks: Record<string, string[]> = {};

  for (const cardId of Object.keys(cards)) {
    backlinks[cardId] = [];
  }

  for (const card of Object.values(cards)) {
    const links = card.links || extractLinks(card.body);
    for (const targetId of links) {
      if (backlinks[targetId]) {
        if (!backlinks[targetId].includes(card.id)) {
          backlinks[targetId].push(card.id);
        }
      } else {
        backlinks[targetId] = [card.id];
      }
    }
  }

  return backlinks;
}

/**
 * When a card's title changes, automatically update all [[#targetId|OldTitle]] links
 * across all cards to [[#targetId|NewTitle]].
 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function updateLinkedTitles(
  cards: Record<string, CardNode>,
  renamedCardId: string,
  newTitle: string
): Record<string, CardNode> {
  const updatedCards: Record<string, CardNode> = {};
  const cleanTitle = newTitle.replace(/[|\]]/g, '').trim();

  for (const [id, card] of Object.entries(cards)) {
    if (!card.body.includes(`[[#${renamedCardId}`)) {
      updatedCards[id] = card;
      continue;
    }

    // Replace [[#renamedCardId]] or [[#renamedCardId|AnyOldTitle]]
    const regex = new RegExp(`\\[\\[#${escapeRegExp(renamedCardId)}(?:\\|[^\\]]+)?\\]\\]`, 'g');
    const newBody = card.body.replace(regex, `[[#${renamedCardId}|${cleanTitle}]]`);
    updatedCards[id] = {
      ...card,
      body: newBody,
      links: extractLinks(newBody),
    };
  }

  return updatedCards;
}
// ---------------------------------------------------------------------------
// Markdown <-> tree serialization
//
// File format (one card):
//
//   ## Title <!-- card:id="x" status="ready" role="task" rev="3" -->
//   Body markdown. Lines that would read as headings are escaped with "\".
//
//   <!-- card:acceptance -->
//   - [ ] criteria
//   <!-- /card:acceptance -->
//
//   <!-- card:outcome -->
//   what was delivered
//   <!-- /card:outcome -->
//
//   <!-- card:log
//   {"at":"…","actor":"claude-1","action":"claimed"}
//   -->
//
// Heading depth encodes the tree. Cards deeper than six levels are written as
// "######" headings carrying an explicit parent="…" attribute.
// ---------------------------------------------------------------------------

export interface ParseDiagnostic {
  line: number;
  message: string;
}

export interface ParseResult {
  doc: DocumentState;
  warnings: ParseDiagnostic[];
}

const HEADING_REGEX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const TRAILING_META_REGEX = /<!--\s*card:((?:\s*[\w-]+="[^"]*")*)\s*-->\s*$/;
const LEADING_META_REGEX = /^\s*<!--\s*card:((?:\s*[\w-]+="[^"]*")*)\s*-->\s*$/;
const ATTR_REGEX = /([\w-]+)="([^"]*)"/g;
const FENCE_OPEN_REGEX = /^ {0,3}(`{3,}|~{3,})/;
const ESCAPED_HEADING_REGEX = /^( {0,3})\\(\\*#{1,6}(?:[ \t]|$))/;
const HEADING_LIKE_REGEX = /^( {0,3})(\\*#{1,6}(?:[ \t]|$))/;
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const SECTION_NAMES = ['acceptance', 'outcome'] as const;
type SectionName = (typeof SECTION_NAMES)[number];

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/>/g, '&gt;');
}

function unescapeAttr(value: string): string {
  return value.replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_REGEX)) {
    attrs[m[1].toLowerCase()] = unescapeAttr(m[2]);
  }
  return attrs;
}

/**
 * Tracks fenced code blocks line by line. Returns, for each line, whether it is
 * inside (or is a delimiter of) a fenced block and must be treated as literal text.
 */
export function computeFenceMask(lines: string[]): boolean[] {
  const mask: boolean[] = [];
  let open: { char: string; len: number } | null = null;
  for (const line of lines) {
    if (open) {
      mask.push(true);
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === open.char && close[1].length >= open.len) {
        open = null;
      }
      continue;
    }
    const m = line.match(FENCE_OPEN_REGEX);
    if (m) {
      open = { char: m[1][0], len: m[1].length };
      mask.push(true);
    } else {
      mask.push(false);
    }
  }
  return mask;
}

/** Escapes heading-like lines (outside fences) and closes any dangling fence. */
function escapeBlockMarkdown(text: string): string {
  const lines = text.split(/\r?\n/);
  const mask = computeFenceMask(lines);
  const out = lines.map((line, i) => (mask[i] ? line : line.replace(HEADING_LIKE_REGEX, '$1\\$2')));
  // A fence left open would swallow every following card on re-import.
  let open: { char: string; len: number } | null = null;
  for (const line of lines) {
    if (open) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === open.char && close[1].length >= open.len) open = null;
    } else {
      const m = line.match(FENCE_OPEN_REGEX);
      if (m) open = { char: m[1][0], len: m[1].length };
    }
  }
  if (open) out.push(open.char.repeat(open.len));
  return out.join('\n');
}

function unescapeLine(line: string): string {
  return line.replace(ESCAPED_HEADING_REGEX, '$1$2');
}

function applyAttrs(card: CardNode, attrs: Record<string, string>) {
  if (attrs.status && (CARD_STATUSES as readonly string[]).includes(attrs.status.toLowerCase())) {
    card.status = attrs.status.toLowerCase() as CardStatus;
  }
  if (attrs.role && (CARD_ROLES as readonly string[]).includes(attrs.role.toLowerCase())) {
    card.role = attrs.role.toLowerCase() as CardRole;
  }
  if (attrs.rev && /^\d+$/.test(attrs.rev)) card.rev = parseInt(attrs.rev, 10);
  if (attrs.updated) card.updatedAt = attrs.updated;
  if (attrs.owner) card.owner = attrs.owner;
  if (attrs['claim-until']) card.claimExpiresAt = attrs['claim-until'];
  if (attrs.depends) {
    const deps = attrs.depends.split(',').map((d) => d.trim()).filter(Boolean);
    if (deps.length) card.dependsOn = deps;
  }
}

function parseFrontmatter(markdown: string) {
  let title = 'Untitled Specification';
  let mode: DocumentMode = 'plain';
  const extra: string[] = [];
  let rest = markdown;
  let consumedLines = 0;

  if (/^---\r?\n/.test(markdown)) {
    const end = markdown.search(/\r?\n---[ \t]*(\r?\n|$)/);
    if (end !== -1) {
      const fm = markdown.slice(markdown.indexOf('\n') + 1, end);
      const afterFm = markdown.slice(end).replace(/^\r?\n---[ \t]*(\r?\n|$)/, '');
      consumedLines = markdown.length - afterFm.length;
      rest = afterFm;
      for (const line of fm.split(/\r?\n/)) {
        const m = line.match(/^([\w-]+)\s*:\s*(.*)$/);
        const key = m?.[1].toLowerCase();
        const val = m ? unquoteYaml(m[2].trim()) : '';
        if (key === 'title') title = val;
        else if (key === 'mode' && (val === 'agentic' || val === 'plain')) mode = val;
        else if (line.trim()) extra.push(line);
      }
    }
  }
  const lineOffset = markdown.slice(0, consumedLines).split('\n').length - 1;
  return { title, mode, extra, rest, lineOffset };
}

function unquoteYaml(val: string): string {
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    return val.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
    return val.slice(1, -1).replace(/''/g, "'");
  }
  return val;
}

function quoteYaml(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

interface RawBlock {
  line: number;
  level: number;
  title: string;
  attrs: Record<string, string> | null;
  bodyLines: string[];
  bodyMask: boolean[];
}

/**
 * Parses raw Markdown text with frontmatter and ATX headings (with invisible comment metadata)
 * into a structured tree of CardNodes, reporting recoverable problems as warnings.
 */
export function parseSpecMarkdown(rawMarkdown: string): ParseResult {
  const warnings: ParseDiagnostic[] = [];
  const normalized = rawMarkdown.replace(/^\uFEFF/, '');
  const fm = parseFrontmatter(normalized);
  const lines = fm.rest.split(/\r?\n/);
  const mask = computeFenceMask(lines);

  const blocks: RawBlock[] = [];
  const preamble: string[] = [];
  let current: RawBlock | null = null;

  lines.forEach((line, i) => {
    const heading = mask[i] ? null : line.match(HEADING_REGEX);
    if (heading) {
      let title = heading[2] ?? '';
      let attrs: Record<string, string> | null = null;
      const meta = title.match(TRAILING_META_REGEX);
      if (meta) {
        attrs = parseAttrs(meta[1]);
        title = title.slice(0, meta.index).trim();
      }
      // Strip optional closing hashes ("## Title ##")
      title = title.replace(/[ \t]+#+$/, '').trim();
      current = { line: i + 1 + fm.lineOffset, level: heading[1].length, title, attrs, bodyLines: [], bodyMask: [] };
      blocks.push(current);
    } else if (current) {
      current.bodyLines.push(line);
      current.bodyMask.push(mask[i]);
    } else {
      preamble.push(mask[i] ? line : unescapeLine(line));
    }
  });

  // Legacy support: metadata comment on one of the first lines below the heading.
  for (const block of blocks) {
    if (block.attrs) continue;
    for (let i = 0; i < Math.min(block.bodyLines.length, 3); i++) {
      if (block.bodyMask[i]) break;
      const m = block.bodyLines[i].match(LEADING_META_REGEX);
      if (m) {
        block.attrs = parseAttrs(m[1]);
        block.bodyLines.splice(i, 1);
        block.bodyMask.splice(i, 1);
        break;
      }
      if (block.bodyLines[i].trim()) break;
    }
  }

  // Reserve explicit IDs first so auto-generated slugs never steal them.
  const usedIds = new Set<string>();
  const explicitIds = new Set<string>();
  for (const block of blocks) {
    const id = block.attrs?.id;
    if (id && VALID_ID_REGEX.test(id)) explicitIds.add(id);
  }
  const reserved = new Set<string>(explicitIds);

  const cards: Record<string, CardNode> = {};
  const levelStack: (string | null)[] = [null, null, null, null, null, null, null];
  const orderCount = new Map<string | null, number>();

  for (const block of blocks) {
    let id = block.attrs?.id ?? '';
    if (id && !VALID_ID_REGEX.test(id)) {
      warnings.push({ line: block.line, message: `Invalid card id "${id}" was replaced with a generated id.` });
      id = '';
    }
    if (id && usedIds.has(id)) {
      const newId = generateSlug(id, new Set([...usedIds, ...reserved]));
      warnings.push({ line: block.line, message: `Duplicate card id "${id}" renamed to "${newId}".` });
      id = newId;
    }
    if (!id) {
      id = generateSlug(block.title || `card-${blocks.indexOf(block) + 1}`, new Set([...usedIds, ...reserved]));
    }
    usedIds.add(id);
    reserved.add(id);

    // Determine parent: explicit parent attribute (deep cards) or heading level.
    const level = block.level;
    let parentId: string | null = null;
    const explicitParent = block.attrs?.parent;
    if (explicitParent && cards[explicitParent]) {
      parentId = explicitParent;
    } else {
      if (explicitParent) {
        warnings.push({ line: block.line, message: `Unknown parent "${explicitParent}"; placed by heading level.` });
      }
      for (let l = level - 1; l >= 1; l--) {
        if (levelStack[l]) {
          parentId = levelStack[l];
          break;
        }
      }
    }
    for (let l = level; l < levelStack.length; l++) levelStack[l] = null;
    levelStack[level] = id;

    const order = orderCount.get(parentId) ?? 0;
    orderCount.set(parentId, order + 1);

    const { body, sections, log } = splitCardBody(block.bodyLines, block.bodyMask, block.line, warnings);

    const card: CardNode = {
      id,
      title: block.title,
      body,
      status: 'draft',
      role: fm.mode === 'agentic' ? 'spec' : undefined,
      parentId,
      order,
      links: extractLinks(body),
    };
    if (block.attrs) applyAttrs(card, block.attrs);
    if (sections.acceptance !== undefined) card.acceptance = sections.acceptance;
    if (sections.outcome !== undefined) card.outcome = sections.outcome;
    if (log.length) card.log = log;
    cards[id] = card;
  }

  const doc: DocumentState = { title: fm.title, mode: fm.mode, cards };
  const preambleText = preamble.join('\n').trim();
  if (preambleText) doc.preamble = preambleText;
  if (fm.extra.length) doc.frontmatterExtra = fm.extra;

  if (blocks.length === 0) {
    // No headings: wrap the whole text in a single root card so nothing is lost.
    const rootId = generateSlug(fm.title || 'overview', new Set());
    doc.cards = {
      [rootId]: {
        id: rootId,
        title: fm.title || 'Overview',
        body: preambleText,
        status: 'draft',
        role: fm.mode === 'agentic' ? 'spec' : undefined,
        parentId: null,
        order: 0,
        links: extractLinks(preambleText),
      },
    };
    delete doc.preamble;
  }

  for (const card of Object.values(doc.cards)) {
    for (const dep of card.dependsOn ?? []) {
      if (!doc.cards[dep]) warnings.push({ line: 0, message: `Card "${card.id}" depends on unknown card "${dep}".` });
    }
  }

  return { doc, warnings };
}

function splitCardBody(
  lines: string[],
  mask: boolean[],
  headingLine: number,
  warnings: ParseDiagnostic[]
): { body: string; sections: Partial<Record<SectionName, string>>; log: CardLogEntry[] } {
  const bodyLines: string[] = [];
  const sections: Partial<Record<SectionName, string>> = {};
  const log: CardLogEntry[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!mask[i]) {
      const sectionOpen = line.match(/^\s*<!--\s*card:(acceptance|outcome)\s*-->\s*$/);
      if (sectionOpen) {
        const name = sectionOpen[1] as SectionName;
        const content: string[] = [];
        i++;
        while (i < lines.length && !(!mask[i] && new RegExp(`^\\s*<!--\\s*/card:${name}\\s*-->\\s*$`).test(lines[i]))) {
          content.push(mask[i] ? lines[i] : unescapeLine(lines[i]));
          i++;
        }
        i++; // skip closing marker
        sections[name] = content.join('\n').trim();
        continue;
      }
      if (/^\s*<!--\s*card:log\s*$/.test(line)) {
        i++;
        while (i < lines.length && !/^\s*-->\s*$/.test(lines[i])) {
          const raw = lines[i].trim();
          if (raw) {
            try {
              const entry = JSON.parse(raw);
              if (entry && typeof entry.at === 'string' && typeof entry.actor === 'string' && typeof entry.action === 'string') {
                log.push({ at: entry.at, actor: entry.actor, action: entry.action, ...(entry.note ? { note: String(entry.note) } : {}) });
              }
            } catch {
              warnings.push({ line: headingLine, message: `Unreadable log entry skipped: ${raw.slice(0, 60)}` });
            }
          }
          i++;
        }
        i++;
        continue;
      }
    }
    bodyLines.push(mask[i] ? line : unescapeLine(line));
    i++;
  }
  return { body: bodyLines.join('\n').trim(), sections, log };
}

export function markdownToTree(rawMarkdown: string): DocumentState {
  return parseSpecMarkdown(rawMarkdown).doc;
}

function serializeLogEntry(entry: CardLogEntry): string {
  // Escape ">" so a note can never terminate the surrounding HTML comment.
  return JSON.stringify(entry).replace(/>/g, '\\u003e');
}

/**
 * Serializes the CardNode tree back into a formatted, bi-directional Markdown document.
 */
export function treeToMarkdown(doc: DocumentState): string {
  const { title, mode, cards } = doc;
  const lines: string[] = [];

  lines.push('---');
  lines.push(`title: ${quoteYaml(title)}`);
  lines.push(`mode: ${quoteYaml(mode)}`);
  for (const extra of doc.frontmatterExtra ?? []) lines.push(extra);
  lines.push('---');
  lines.push('');

  if (doc.preamble?.trim()) {
    lines.push(escapeBlockMarkdown(doc.preamble.trim()));
    lines.push('');
  }

  const childrenMap = new Map<string | null, CardNode[]>();
  for (const card of Object.values(cards)) {
    const key = card.parentId && cards[card.parentId] ? card.parentId : null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(card);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const card of childrenMap.get(parentId) ?? []) {
      if (visited.has(card.id)) continue;
      visited.add(card.id);

      const attrs: string[] = [`id="${card.id}"`, `status="${card.status}"`];
      if (card.role) attrs.push(`role="${card.role}"`);
      if (card.rev !== undefined) attrs.push(`rev="${card.rev}"`);
      if (card.updatedAt) attrs.push(`updated="${escapeAttr(card.updatedAt)}"`);
      if (card.owner) attrs.push(`owner="${escapeAttr(card.owner)}"`);
      if (card.claimExpiresAt) attrs.push(`claim-until="${escapeAttr(card.claimExpiresAt)}"`);
      if (card.dependsOn?.length) attrs.push(`depends="${escapeAttr(card.dependsOn.join(','))}"`);
      if (depth > 6 && card.parentId) attrs.push(`parent="${card.parentId}"`);

      const headingTitle = card.title.replace(/[\r\n]+/g, ' ').trim();
      lines.push(`${'#'.repeat(Math.min(depth, 6))} ${headingTitle} <!-- card:${attrs.join(' ')} -->`);
      if (card.body.trim()) lines.push(escapeBlockMarkdown(card.body.trim()));
      for (const name of SECTION_NAMES) {
        const value = card[name];
        if (value === undefined) continue;
        lines.push('');
        lines.push(`<!-- card:${name} -->`);
        if (value.trim()) lines.push(escapeBlockMarkdown(value.trim()));
        lines.push(`<!-- /card:${name} -->`);
      }
      if (card.log?.length) {
        lines.push('');
        lines.push('<!-- card:log');
        for (const entry of card.log) lines.push(serializeLogEntry(entry));
        lines.push('-->');
      }
      lines.push('');

      walk(card.id, depth + 1);
    }
  };

  walk(null, 1);

  return lines.join('\n').trim() + '\n';
}
