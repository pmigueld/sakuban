import { CardNode, ContextSliceResult, FullDocumentSliceResult, DOC_ROOT_ID } from '../types';
import { extractLinks } from './markdownEngine';

/**
 * Deterministic Context Slice Compiler
 * A card is an independent execution slice. Its context consists strictly of:
 * 1. Ancestor Chain: Column 1 Root down to immediate parent (excluding siblings)
 * 2. Explicit Linked References: Any card referenced via [[#id|Title]] in target card or ancestor chain
 * 3. Target Card: The selected card itself
 */
export function compileCardContextSlice(
  cardId: string,
  cards: Record<string, CardNode>
): ContextSliceResult | null {
  const targetCard = cards[cardId];
  if (!targetCard) return null;

  // 1. Traverse up the tree to build ancestor chain: [Root, ..., Parent]
  const ancestorChain: CardNode[] = [];
  let currParentId = targetCard.parentId;
  const visited = new Set<string>();

  while (currParentId && cards[currParentId] && !visited.has(currParentId)) {
    visited.add(currParentId);
    ancestorChain.push(cards[currParentId]);
    currParentId = cards[currParentId].parentId;
  }
  ancestorChain.reverse(); // Now ordered: Root -> ... -> Immediate Parent

  // 2. Collect explicit linked references from target card and its ancestor chain
  const linkedIdsToCollect = new Set<string>();

  const targetLinks = targetCard.links?.length > 0 ? targetCard.links : extractLinks(targetCard.body);
  for (const linkId of targetLinks) {
    linkedIdsToCollect.add(linkId);
  }

  for (const ancestor of ancestorChain) {
    const ancestorLinks = ancestor.links?.length > 0 ? ancestor.links : extractLinks(ancestor.body);
    for (const linkId of ancestorLinks) {
      linkedIdsToCollect.add(linkId);
    }
  }

  // Exclude target card and ancestors from explicit linked references list to prevent redundancy
  linkedIdsToCollect.delete(targetCard.id);
  for (const ancestor of ancestorChain) {
    linkedIdsToCollect.delete(ancestor.id);
  }

  const explicitLinks: CardNode[] = [];
  for (const linkId of linkedIdsToCollect) {
    if (cards[linkId]) {
      explicitLinks.push(cards[linkId]);
    }
  }

  // Sort explicit links deterministically by id
  explicitLinks.sort((a, b) => a.id.localeCompare(b.id));

  // 3. Compile clean Markdown Slice
  const mdParts: string[] = [];

  mdParts.push(`# Project Context: Ancestor Lineage for [${targetCard.title}]`);
  if (ancestorChain.length === 0) {
    mdParts.push(`*(This card is a Root Level 1 item with no parent context)*\n`);
  } else {
    ancestorChain.forEach((ancestor, index) => {
      const depth = index + 1;
      const prefix = '#'.repeat(Math.min(depth + 1, 6));
      const roleStr = ancestor.role ? ` [Role: ${ancestor.role}]` : '';
      mdParts.push(`${prefix} Level ${depth}: ${ancestor.title} (${ancestor.id})${roleStr}`);
      if (ancestor.body.trim()) {
        mdParts.push(ancestor.body.trim());
      }
      mdParts.push('');
    });
  }

  if (explicitLinks.length > 0) {
    mdParts.push(`\n# Explicit Linked References (${explicitLinks.length})`);
    for (const ref of explicitLinks) {
      const roleStr = ref.role ? ` [Role: ${ref.role}]` : '';
      mdParts.push(`### Reference: ${ref.title} (#${ref.id}) [Status: ${ref.status}]${roleStr}`);
      if (ref.body.trim()) {
        mdParts.push(ref.body.trim());
      }
      mdParts.push('');
    }
  }

  mdParts.push(`\n# Target Execution Slice`);
  const targetRoleStr = targetCard.role ? ` [Role: ${targetCard.role}]` : '';
  mdParts.push(`## ${targetCard.title} [Status: ${targetCard.status}]${targetRoleStr}`);
  mdParts.push(`- Card ID: \`${targetCard.id}\``);
  if (targetCard.parentId) {
    mdParts.push(`- Parent ID: \`${targetCard.parentId}\``);
  }
  mdParts.push('');
  if (targetCard.body.trim()) {
    mdParts.push(targetCard.body.trim());
  } else {
    mdParts.push('*(Empty card specification)*');
  }

  const markdownSlice = mdParts.join('\n');

  // 4. Compile Agent XML Slice
  const xmlParts: string[] = [];
  xmlParts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  xmlParts.push(`<execution_slice id="${escapeXml(targetCard.id)}">`);

  xmlParts.push(`  <project_context>`);
  if (ancestorChain.length === 0) {
    xmlParts.push(`    <!-- Target card is root item -->`);
  } else {
    ancestorChain.forEach((ancestor, idx) => {
      xmlParts.push(
        `    <ancestor depth="${idx + 1}" id="${escapeXml(ancestor.id)}" status="${escapeXml(
          ancestor.status
        )}"${ancestor.role ? ` role="${escapeXml(ancestor.role)}"` : ''}>`
      );
      xmlParts.push(`      <title>${escapeXml(ancestor.title)}</title>`);
      xmlParts.push(`      <body><![CDATA[${ancestor.body.trim()}]]></body>`);
      xmlParts.push(`    </ancestor>`);
    });
  }
  xmlParts.push(`  </project_context>`);

  xmlParts.push(`  <linked_references count="${explicitLinks.length}">`);
  for (const ref of explicitLinks) {
    xmlParts.push(
      `    <reference id="${escapeXml(ref.id)}" status="${escapeXml(ref.status)}"${
        ref.role ? ` role="${escapeXml(ref.role)}"` : ''
      }>`
    );
    xmlParts.push(`      <title>${escapeXml(ref.title)}</title>`);
    xmlParts.push(`      <body><![CDATA[${ref.body.trim()}]]></body>`);
    xmlParts.push(`    </reference>`);
  }
  xmlParts.push(`  </linked_references>`);

  xmlParts.push(
    `  <target_card id="${escapeXml(targetCard.id)}" status="${escapeXml(targetCard.status)}"${
      targetCard.role ? ` role="${escapeXml(targetCard.role)}"` : ''
    }>`
  );
  xmlParts.push(`    <title>${escapeXml(targetCard.title)}</title>`);
  xmlParts.push(`    <body><![CDATA[${targetCard.body.trim()}]]></body>`);
  xmlParts.push(`  </target_card>`);
  xmlParts.push(`</execution_slice>`);

  const xmlSlice = xmlParts.join('\n');
  const charCount = xmlSlice.length;
  const tokenEstimate = Math.ceil(charCount / 4);

  return {
    cardId,
    targetCard,
    ancestorChain,
    explicitLinks,
    markdownSlice,
    xmlSlice,
    charCount,
    tokenEstimate,
  };
}

function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '&':
        return '&amp;';
      case '\'':
        return '&apos;';
      case '"':
        return '&quot;';
      default:
        return c;
    }
  });
}

/**
 * Calculates cumulative token estimate for a branch of cards (ancestors + active card)
 */
export function calculateBranchTokens(activeCardId: string, cards: Record<string, CardNode>): number {
  let totalChars = 0;

  if (activeCardId === DOC_ROOT_ID) {
    for (const c of Object.values(cards)) {
      totalChars += c.title.length + c.body.length;
    }
    return Math.ceil(totalChars / 4);
  }

  let curr: CardNode | undefined = cards[activeCardId];
  const visited = new Set<string>();

  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    totalChars += curr.title.length + curr.body.length;
    curr = curr.parentId ? cards[curr.parentId] : undefined;
  }

  return Math.ceil(totalChars / 4);
}

/**
 * Compiles a full document context slice (Select All)
 * Encompasses the entire document hierarchy, metadata, all sections, and explicit references
 */
export function compileFullDocumentContextSlice(
  doc: { title: string; mode: string; cards: Record<string, CardNode> }
): FullDocumentSliceResult {
  const cards = doc.cards;
  const rootCards = Object.values(cards)
    .filter((c) => c.parentId === null)
    .sort((a, b) => a.order - b.order);

  // Traverse tree in natural hierarchical order (e.g., 1 -> 1.1 -> 1.2 -> 2 -> 2.1)
  const orderedCards: CardNode[] = [];
  const cardHierarchyNumbers: Record<string, string> = {};

  const traverse = (parentId: string | null, prefix: string) => {
    const siblings = Object.values(cards)
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.order - b.order);

    siblings.forEach((c, idx) => {
      const num = prefix ? `${prefix}.${idx + 1}` : `${idx + 1}`;
      cardHierarchyNumbers[c.id] = num;
      orderedCards.push(c);
      traverse(c.id, num);
    });
  };

  traverse(null, '');

  // Collect all unique explicit references across the entire document
  const linkedIds = new Set<string>();
  for (const c of orderedCards) {
    const links = c.links?.length > 0 ? c.links : extractLinks(c.body);
    for (const l of links) {
      if (cards[l]) linkedIds.add(l);
    }
  }
  const explicitLinks = Array.from(linkedIds)
    .map((id) => cards[id])
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));

  // 1. Compile Full Document Markdown Slice
  const mdParts: string[] = [];
  mdParts.push(`# Full Document Context Slice: ${doc.title}`);
  mdParts.push(
    `*Scope: Complete Document (${orderedCards.length} cards, ${rootCards.length} root branches) | Mode: ${doc.mode}*\n`
  );

  if (explicitLinks.length > 0) {
    mdParts.push(`## Explicit Linked References Across Document (${explicitLinks.length})`);
    for (const ref of explicitLinks) {
      const roleStr = ref.role ? ` [Role: ${ref.role}]` : '';
      mdParts.push(`- [[#${ref.id}|${ref.title}]] [Status: ${ref.status}]${roleStr}`);
    }
    mdParts.push('');
  }

  mdParts.push(`## Complete Document Specifications`);
  for (const card of orderedCards) {
    const hierNum = cardHierarchyNumbers[card.id] || '1';
    const depth = hierNum.split('.').length;
    const headerPrefix = '#'.repeat(Math.min(depth + 1, 6));
    const roleStr = card.role ? ` [Role: ${card.role}]` : '';
    mdParts.push(`\n${headerPrefix} ${hierNum} ${card.title} [Status: ${card.status}]${roleStr}`);
    mdParts.push(
      `- Card ID: \`${card.id}\`${card.parentId ? ` | Parent: \`${card.parentId}\`` : ' | Root Branch'}`
    );
    if (card.body.trim()) {
      mdParts.push(`\n${card.body.trim()}`);
    } else {
      mdParts.push(`\n*(Empty card content)*`);
    }
  }

  const markdownSlice = mdParts.join('\n');

  // 2. Compile Full Document Agent XML Slice
  const xmlParts: string[] = [];
  xmlParts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  xmlParts.push(`<execution_slice scope="full_document" total_cards="${orderedCards.length}">`);
  xmlParts.push(`  <document_meta>`);
  xmlParts.push(`    <title>${escapeXml(doc.title)}</title>`);
  xmlParts.push(`    <mode>${escapeXml(doc.mode)}</mode>`);
  xmlParts.push(`    <total_cards>${orderedCards.length}</total_cards>`);
  xmlParts.push(`    <root_branches_count>${rootCards.length}</root_branches_count>`);
  xmlParts.push(`  </document_meta>`);

  xmlParts.push(`  <linked_references count="${explicitLinks.length}">`);
  for (const ref of explicitLinks) {
    xmlParts.push(
      `    <reference id="${escapeXml(ref.id)}" status="${escapeXml(ref.status)}"${
        ref.role ? ` role="${escapeXml(ref.role)}"` : ''
      }>`
    );
    xmlParts.push(`      <title>${escapeXml(ref.title)}</title>`);
    xmlParts.push(`      <body><![CDATA[${ref.body.trim()}]]></body>`);
    xmlParts.push(`    </reference>`);
  }
  xmlParts.push(`  </linked_references>`);

  xmlParts.push(`  <cards count="${orderedCards.length}">`);
  for (const card of orderedCards) {
    const hierNum = cardHierarchyNumbers[card.id] || '1';
    const depth = hierNum.split('.').length;
    xmlParts.push(
      `    <card id="${escapeXml(card.id)}" depth="${depth}" section="${hierNum}" status="${escapeXml(
        card.status
      )}"${card.parentId ? ` parent_id="${escapeXml(card.parentId)}"` : ''}${
        card.role ? ` role="${escapeXml(card.role)}"` : ''
      }>`
    );
    xmlParts.push(`      <title>${escapeXml(card.title)}</title>`);
    xmlParts.push(`      <body><![CDATA[${card.body.trim()}]]></body>`);
    xmlParts.push(`    </card>`);
  }
  xmlParts.push(`  </cards>`);
  xmlParts.push(`</execution_slice>`);

  const xmlSlice = xmlParts.join('\n');
  const charCount = xmlSlice.length;
  const tokenEstimate = Math.ceil(charCount / 4);

  return {
    scope: 'all',
    title: doc.title,
    totalCards: orderedCards.length,
    rootCards,
    allCards: orderedCards,
    explicitLinks,
    markdownSlice,
    xmlSlice,
    charCount,
    tokenEstimate,
  };
}
