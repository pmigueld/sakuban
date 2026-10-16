import { CardNode, CardRole, CardStatus, DocumentMode, DocumentState } from '../types';

export const LINK_REGEX = /\[\[#([a-zA-Z0-9_-]+)(?:\|([^\]]+))?\]\]/g;
const COMMENT_REGEX = /<!--\s*card:id="([^"]+)"(?:\s+status="([^"]+)")?(?:\s+role="([^"]+)")?\s*-->/;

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
    const regex = new RegExp(`\\[\\[#${renamedCardId}(?:\\|[^\\]]+)?\\]\\]`, 'g');
    const newBody = card.body.replace(regex, `[[#${renamedCardId}|${cleanTitle}]]`);
    updatedCards[id] = {
      ...card,
      body: newBody,
      links: extractLinks(newBody),
    };
  }

  return updatedCards;
}

/**
 * Parses raw Markdown text with frontmatter and ATX headings (with invisible comment metadata)
 * into a structured tree of CardNodes.
 */
export function markdownToTree(rawMarkdown: string): DocumentState {
  let docTitle = 'Sakuban Keikaku Specification';
  let docMode: DocumentMode = 'plain';

  let markdown = rawMarkdown.trim();

  // 1. Parse frontmatter if present
  if (markdown.startsWith('---')) {
    const endFmIndex = markdown.indexOf('\n---', 3);
    if (endFmIndex !== -1) {
      const fmContent = markdown.slice(3, endFmIndex).trim();
      markdown = markdown.slice(endFmIndex + 4).trim();

      const lines = fmContent.split('\n');
      for (const line of lines) {
        const colonIdx = line.indexOf(':');
        if (colonIdx !== -1) {
          const key = line.slice(0, colonIdx).trim().toLowerCase();
          const val = line.slice(colonIdx + 1).trim();
          if (key === 'title') {
            docTitle = val.replace(/^["']|["']$/g, '');
          } else if (key === 'mode') {
            const cleanVal = val.replace(/^["']|["']$/g, '').toLowerCase();
            if (cleanVal === 'agentic' || cleanVal === 'plain') {
              docMode = cleanVal as DocumentMode;
            }
          }
        }
      }
    }
  }

  const lines = markdown.split(/\r?\n/);
  const cards: Record<string, CardNode> = {};
  const existingIds = new Set<string>();

  // Temporary stack tracking active ancestor headings: index = column level (1 to 6)
  const ancestorStack: (string | null)[] = [null, null, null, null, null, null, null];
  const siblingOrderCount: Record<string, number> = { root: 0 };

  interface RawHeadingBlock {
    level: number;
    title: string;
    id: string;
    status: CardStatus;
    role?: CardRole;
    bodyLines: string[];
  }

  const blocks: RawHeadingBlock[] = [];
  let currentBlock: RawHeadingBlock | null = null;
  const preHeadingLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      if (currentBlock) {
        blocks.push(currentBlock);
      }
      const hashes = headingMatch[1];
      const level = hashes.length;
      let rawHeadingText = headingMatch[2].trim();

      let cardId = '';
      let status: CardStatus = 'draft';
      let role: CardRole | undefined = undefined;

      const commentMatch = rawHeadingText.match(COMMENT_REGEX);
      if (commentMatch) {
        cardId = commentMatch[1];
        if (commentMatch[2]) {
          const parsedStatus = commentMatch[2].toLowerCase() as CardStatus;
          if (['draft', 'ready', 'in-progress', 'done', 'blocked'].includes(parsedStatus)) {
            status = parsedStatus;
          }
        }
        if (commentMatch[3]) {
          const parsedRole = commentMatch[3].toLowerCase() as CardRole;
          if (['context', 'spec', 'task', 'constraint'].includes(parsedRole)) {
            role = parsedRole;
          }
        }
        rawHeadingText = rawHeadingText.replace(COMMENT_REGEX, '').trim();
      }

      if (!cardId) {
        cardId = generateSlug(rawHeadingText || `card-${blocks.length + 1}`, existingIds);
      } else {
        existingIds.add(cardId);
      }

      currentBlock = {
        level,
        title: rawHeadingText,
        id: cardId,
        status,
        role,
        bodyLines: [],
      };
    } else {
      if (currentBlock) {
        currentBlock.bodyLines.push(line);
      } else {
        if (line.trim().length > 0) {
          preHeadingLines.push(line);
        }
      }
    }
  }

  if (currentBlock) {
    blocks.push(currentBlock);
  }

  // If there were lines before the first heading, create a default root card or attach
  if (blocks.length === 0) {
    // Empty document or plain text without headings
    const rootId = generateSlug(docTitle || 'overview', existingIds);
    cards[rootId] = {
      id: rootId,
      title: docTitle || 'Overview',
      body: preHeadingLines.join('\n').trim(),
      status: 'draft',
      role: docMode === 'agentic' ? 'spec' : undefined,
      parentId: null,
      order: 0,
      links: extractLinks(preHeadingLines.join('\n')),
    };
    return { title: docTitle, mode: docMode, cards };
  }

  // If there were pre-heading lines, prepend them to the first block
  if (preHeadingLines.length > 0 && blocks.length > 0) {
    blocks[0].bodyLines = [...preHeadingLines, '', ...blocks[0].bodyLines];
  }

  // Construct hierarchy based on heading levels
  for (const block of blocks) {
    // Check if any leading body line contains comment metadata
    for (let i = 0; i < Math.min(block.bodyLines.length, 3); i++) {
      const match = block.bodyLines[i].match(COMMENT_REGEX);
      if (match) {
        if (match[1]) block.id = match[1];
        if (match[2]) {
          const parsedStatus = match[2].toLowerCase() as CardStatus;
          if (['draft', 'ready', 'in-progress', 'done', 'blocked'].includes(parsedStatus)) {
            block.status = parsedStatus;
          }
        }
        if (match[3]) {
          const parsedRole = match[3].toLowerCase() as CardRole;
          if (['context', 'spec', 'task', 'constraint'].includes(parsedRole)) {
            block.role = parsedRole;
          }
        }
        block.bodyLines.splice(i, 1);
        break;
      }
    }

    const level = Math.min(Math.max(block.level, 1), 6);
    let parentId: string | null = null;

    // Find immediate ancestor at lower level
    for (let l = level - 1; l >= 1; l--) {
      if (ancestorStack[l]) {
        parentId = ancestorStack[l];
        break;
      }
    }

    // Clear deeper ancestor slots
    for (let l = level; l < ancestorStack.length; l++) {
      ancestorStack[l] = null;
    }
    ancestorStack[level] = block.id;

    const parentKey = parentId ?? 'root';
    const currentOrder = siblingOrderCount[parentKey] ?? 0;
    siblingOrderCount[parentKey] = currentOrder + 1;

    const bodyText = block.bodyLines.join('\n').trim();

    cards[block.id] = {
      id: block.id,
      title: block.title,
      body: bodyText,
      status: block.status,
      role: block.role ?? (docMode === 'agentic' ? 'spec' : undefined),
      parentId,
      order: currentOrder,
      links: extractLinks(bodyText),
    };
  }

  return {
    title: docTitle,
    mode: docMode,
    cards,
  };
}

/**
 * Serializes the CardNode tree back into a formatted, bi-directional Markdown document.
 */
export function treeToMarkdown(doc: DocumentState): string {
  const { title, mode, cards } = doc;
  const lines: string[] = [];

  // Frontmatter
  lines.push('---');
  lines.push(`title: "${title.replace(/"/g, '\\"')}"`);
  lines.push(`mode: "${mode}"`);
  lines.push('---');
  lines.push('');

  // Group children by parentId
  const childrenMap: Record<string, CardNode[]> = {};
  for (const card of Object.values(cards)) {
    const key = card.parentId ?? 'root';
    if (!childrenMap[key]) {
      childrenMap[key] = [];
    }
    childrenMap[key].push(card);
  }

  // Sort each group by order
  for (const key of Object.keys(childrenMap)) {
    childrenMap[key].sort((a, b) => a.order - b.order);
  }

  // Depth-first walk to render ATX headings
  function walk(parentId: string | null, depth: number) {
    const key = parentId ?? 'root';
    const children = childrenMap[key] || [];

    for (const card of children) {
      const hashes = '#'.repeat(Math.min(Math.max(depth, 1), 6));
      let commentAttrs = `id="${card.id}" status="${card.status}"`;
      if (card.role) {
        commentAttrs += ` role="${card.role}"`;
      }
      lines.push(`${hashes} ${card.title} <!-- card:${commentAttrs} -->`);
      if (card.body.trim()) {
        lines.push(card.body.trim());
      }
      lines.push('');

      walk(card.id, depth + 1);
    }
  }

  walk(null, 1);

  return lines.join('\n').trim() + '\n';
}
