import { CardNode, ContextSliceResult, FullDocumentSliceResult, SliceCardSummary, DOC_ROOT_ID } from '../types';
import { computeBacklinks, extractLinks } from './markdownEngine';
import { isClaimActive } from './specOps';

export interface SliceOptions {
  /** Document-level brief (the Markdown preamble), included at the top of every slice. */
  preamble?: string;
  /** Soft token budget; long bodies of supporting cards are trimmed to fit. */
  budgetTokens?: number;
  /** 1 (default): cards linked from the target and its ancestors. 2: also the cards those link to. */
  linkDepth?: 1 | 2;
  /** Include full bodies of sibling cards instead of titles and status only. */
  siblingBodies?: boolean;
  /** Include full bodies of child cards instead of titles and status only. */
  childBodies?: boolean;
  now?: Date;
}

const TRIMMED_BODY_CHARS = 600;

const linksOf = (card: CardNode) => (card.links?.length > 0 ? card.links : extractLinks(card.body));

function summarize(card: CardNode, now: Date): SliceCardSummary {
  const summary: SliceCardSummary = { id: card.id, title: card.title, status: card.status };
  if (card.role) summary.role = card.role;
  if (isClaimActive(card, now)) summary.owner = card.owner;
  if (card.outcome) summary.outcome = card.outcome;
  return summary;
}

function sortedChildren(parentId: string | null, cards: Record<string, CardNode>): CardNode[] {
  return Object.values(cards)
    .filter((c) => c.parentId === parentId)
    .sort((a, b) => a.order - b.order);
}

function trimBody(body: string): string {
  const text = body.trim();
  if (text.length <= TRIMMED_BODY_CHARS) return text;
  return `${text.slice(0, TRIMMED_BODY_CHARS).trimEnd()}\n…(trimmed to fit the token budget)`;
}

/**
 * Deterministic Context Slice Compiler
 * A card is an independent execution slice. Its context consists of:
 * 1. Ancestor Chain: Column 1 Root down to immediate parent (excluding sibling bodies)
 * 2. Explicit Linked References: cards referenced via [[#id|Title]] in the target or its ancestors
 * 3. Dependencies (dependsOn) and inherited constraint cards along the lineage
 * 4. Awareness summaries: siblings (parallel work), children and backlinks — titles/status only
 * 5. Target Card: the selected card itself, with acceptance criteria and claim info
 */
export function compileCardContextSlice(
  cardId: string,
  cards: Record<string, CardNode>,
  options: SliceOptions = {}
): ContextSliceResult | null {
  const targetCard = cards[cardId];
  if (!targetCard) return null;
  const now = options.now ?? new Date();

  // 1. Ancestor chain: [Root, ..., Parent]
  const ancestorChain: CardNode[] = [];
  let currParentId = targetCard.parentId;
  const visited = new Set<string>();
  while (currParentId && cards[currParentId] && !visited.has(currParentId)) {
    visited.add(currParentId);
    ancestorChain.push(cards[currParentId]);
    currParentId = cards[currParentId].parentId;
  }
  ancestorChain.reverse();
  const lineageIds = new Set([targetCard.id, ...ancestorChain.map((a) => a.id)]);

  // 2. Explicit links from the target and its ancestors
  const linkedIds = new Set<string>();
  for (const c of [targetCard, ...ancestorChain]) for (const id of linksOf(c)) linkedIds.add(id);
  for (const id of lineageIds) linkedIds.delete(id);
  // A card that is both linked and a dependency is listed once, as a dependency.
  for (const id of targetCard.dependsOn ?? []) linkedIds.delete(id);
  const explicitLinks = [...linkedIds]
    .map((id) => cards[id])
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));

  // 3. Dependencies and constraints inherited along the lineage
  const dependencies = (targetCard.dependsOn ?? [])
    .map((id) => cards[id])
    .filter((c): c is CardNode => !!c && !lineageIds.has(c.id));
  const included = new Set([...lineageIds, ...linkedIds, ...dependencies.map((d) => d.id)]);

  // Second hop: what the referenced cards themselves link to.
  const indirectLinks: CardNode[] = [];
  if (options.linkDepth === 2) {
    const hop2 = new Set<string>();
    for (const ref of [...explicitLinks, ...dependencies]) for (const id of linksOf(ref)) if (!included.has(id)) hop2.add(id);
    indirectLinks.push(...[...hop2].map((id) => cards[id]).filter(Boolean).sort((a, b) => a.id.localeCompare(b.id)));
    for (const c of indirectLinks) included.add(c.id);
  }
  const constraints: CardNode[] = [];
  for (const parentId of [null, ...ancestorChain.map((a) => a.id)]) {
    for (const c of sortedChildren(parentId, cards)) {
      if (c.role === 'constraint' && !included.has(c.id)) {
        constraints.push(c);
        included.add(c.id);
      }
    }
  }

  // 4. Awareness summaries (or full cards, when asked for)
  const siblingCards = sortedChildren(targetCard.parentId, cards).filter((c) => c.id !== targetCard.id);
  const childCards = sortedChildren(targetCard.id, cards);
  const siblings = siblingCards.map((c) => summarize(c, now));
  const children = childCards.map((c) => summarize(c, now));
  const fullSiblings = options.siblingBodies ? siblingCards.filter((c) => !included.has(c.id)) : [];
  const fullChildren = options.childBodies ? childCards.filter((c) => !included.has(c.id)) : [];
  const backlinks = (computeBacklinks(cards)[targetCard.id] ?? [])
    .filter((id) => cards[id] && id !== targetCard.id)
    .sort()
    .map((id) => summarize(cards[id], now));

  // Bodies of supporting cards, trimmed when over budget (farthest context first).
  const bodies = new Map<string, string>();
  for (const c of [...ancestorChain, ...explicitLinks, ...indirectLinks, ...dependencies, ...constraints, ...fullSiblings, ...fullChildren]) {
    bodies.set(c.id, c.body.trim());
  }
  const truncated: string[] = [];

  const preamble = options.preamble?.trim();
  const claim = isClaimActive(targetCard, now) ? targetCard : null;

  const summaryLine = (s: SliceCardSummary) =>
    `- \`${s.id}\` ${s.title} [Status: ${s.status}]${s.role ? ` [Role: ${s.role}]` : ''}${s.owner ? ` [Claimed by: ${s.owner}]` : ''}`;

  const renderMarkdown = () => {
    const md: string[] = [];
    if (preamble) {
      md.push('# Document Brief', preamble, '');
    }
    md.push(`# Project Context: Ancestor Lineage for [${targetCard.title}]`);
    if (ancestorChain.length === 0) {
      md.push(`*(This card is a Root Level 1 item with no parent context)*\n`);
    } else {
      ancestorChain.forEach((ancestor, index) => {
        const depth = index + 1;
        const prefix = '#'.repeat(Math.min(depth + 1, 6));
        const roleStr = ancestor.role ? ` [Role: ${ancestor.role}]` : '';
        md.push(`${prefix} Level ${depth}: ${ancestor.title} (${ancestor.id})${roleStr}`);
        const body = bodies.get(ancestor.id);
        if (body) md.push(body);
        md.push('');
      });
    }

    const pushRefs = (heading: string, list: CardNode[], label: string) => {
      if (list.length === 0) return;
      md.push(`\n# ${heading} (${list.length})`);
      for (const ref of list) {
        const roleStr = ref.role ? ` [Role: ${ref.role}]` : '';
        md.push(`### ${label}: ${ref.title} (#${ref.id}) [Status: ${ref.status}]${roleStr}`);
        const body = bodies.get(ref.id);
        if (body) md.push(body);
        if (ref.outcome) md.push(`**Outcome:** ${ref.outcome}`);
        md.push('');
      }
    };
    pushRefs('Explicit Linked References', explicitLinks, 'Reference');
    pushRefs('Indirect References (second hop)', indirectLinks, 'Reference');
    pushRefs('Dependencies', dependencies, 'Dependency');
    pushRefs('Inherited Constraints', constraints, 'Constraint');
    pushRefs('Sibling Cards', fullSiblings, 'Sibling');
    pushRefs('Child Cards', fullChildren, 'Child');

    const siblingSummaries = options.siblingBodies ? [] : siblings;
    const childSummaries = options.childBodies ? [] : children;
    if (siblingSummaries.length || childSummaries.length || backlinks.length) {
      md.push(`\n# Parallel Work Awareness`);
      md.push('*Titles and status only. Stay within the target card; coordinate through notes rather than editing these.*');
      if (siblingSummaries.length) md.push('\n**Sibling slices:**', ...siblingSummaries.map(summaryLine));
      if (childSummaries.length) md.push('\n**Sub-slices of the target:**', ...childSummaries.map(summaryLine));
      if (backlinks.length) md.push('\n**Cards referencing the target:**', ...backlinks.map(summaryLine));
    }

    md.push(`\n# Target Execution Slice`);
    const targetRoleStr = targetCard.role ? ` [Role: ${targetCard.role}]` : '';
    md.push(`## ${targetCard.title} [Status: ${targetCard.status}]${targetRoleStr}`);
    md.push(`- Card ID: \`${targetCard.id}\``);
    if (targetCard.parentId) md.push(`- Parent ID: \`${targetCard.parentId}\``);
    md.push(`- Revision: ${targetCard.rev ?? 0}`);
    if (claim) md.push(`- Claimed by: ${claim.owner} until ${claim.claimExpiresAt ?? 'released'}`);
    if (targetCard.dependsOn?.length) md.push(`- Depends on: ${targetCard.dependsOn.map((d) => `\`${d}\``).join(', ')}`);
    md.push('');
    md.push(targetCard.body.trim() || '*(Empty card specification)*');
    if (targetCard.acceptance?.trim()) md.push('', '### Acceptance Criteria', targetCard.acceptance.trim());
    if (targetCard.outcome?.trim()) md.push('', '### Outcome', targetCard.outcome.trim());
    return md.join('\n');
  };

  const attrs = (c: CardNode | SliceCardSummary, extra = '') =>
    `id="${escapeXml(c.id)}" status="${escapeXml(c.status)}"${c.role ? ` role="${escapeXml(c.role)}"` : ''}${extra}`;

  const renderXml = () => {
    const x: string[] = [];
    x.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    x.push(`<execution_slice id="${escapeXml(targetCard.id)}">`);
    if (preamble) x.push(`  <document_brief>${cdata(preamble)}</document_brief>`);

    x.push(`  <project_context>`);
    if (ancestorChain.length === 0) {
      x.push(`    <!-- Target card is root item -->`);
    } else {
      ancestorChain.forEach((ancestor, idx) => {
        x.push(`    <ancestor depth="${idx + 1}" ${attrs(ancestor)}>`);
        x.push(`      <title>${escapeXml(ancestor.title)}</title>`);
        x.push(`      <body>${cdata(bodies.get(ancestor.id) ?? '')}</body>`);
        x.push(`    </ancestor>`);
      });
    }
    x.push(`  </project_context>`);

    const pushRefs = (tag: string, item: string, list: CardNode[]) => {
      x.push(`  <${tag} count="${list.length}">`);
      for (const ref of list) {
        x.push(`    <${item} ${attrs(ref)}>`);
        x.push(`      <title>${escapeXml(ref.title)}</title>`);
        x.push(`      <body>${cdata(bodies.get(ref.id) ?? '')}</body>`);
        if (ref.outcome) x.push(`      <outcome>${cdata(ref.outcome)}</outcome>`);
        x.push(`    </${item}>`);
      }
      x.push(`  </${tag}>`);
    };
    pushRefs('linked_references', 'reference', explicitLinks);
    if (indirectLinks.length) pushRefs('indirect_references', 'reference', indirectLinks);
    if (dependencies.length) pushRefs('dependencies', 'dependency', dependencies);
    if (constraints.length) pushRefs('inherited_constraints', 'constraint', constraints);
    if (fullSiblings.length) pushRefs('immediate_siblings', 'sibling', fullSiblings);
    if (fullChildren.length) pushRefs('immediate_children', 'child', fullChildren);

    const pushSummaries = (tag: string, list: SliceCardSummary[]) => {
      if (!list.length) return;
      x.push(`    <${tag}>`);
      for (const s of list) {
        x.push(`      <card ${attrs(s, s.owner ? ` owner="${escapeXml(s.owner)}"` : '')}>${escapeXml(s.title)}</card>`);
      }
      x.push(`    </${tag}>`);
    };
    const siblingSummaries = options.siblingBodies ? [] : siblings;
    const childSummaries = options.childBodies ? [] : children;
    if (siblingSummaries.length || childSummaries.length || backlinks.length) {
      x.push(`  <awareness note="Titles and status only; do not edit these cards.">`);
      pushSummaries('siblings', siblingSummaries);
      pushSummaries('children', childSummaries);
      pushSummaries('backlinks', backlinks);
      x.push(`  </awareness>`);
    }

    const targetExtra =
      ` rev="${targetCard.rev ?? 0}"` +
      (claim ? ` owner="${escapeXml(claim.owner!)}"` : '') +
      (targetCard.dependsOn?.length ? ` depends_on="${escapeXml(targetCard.dependsOn.join(','))}"` : '');
    x.push(`  <target_card ${attrs(targetCard, targetExtra)}>`);
    x.push(`    <title>${escapeXml(targetCard.title)}</title>`);
    x.push(`    <body>${cdata(targetCard.body.trim())}</body>`);
    if (targetCard.acceptance?.trim()) x.push(`    <acceptance>${cdata(targetCard.acceptance.trim())}</acceptance>`);
    if (targetCard.outcome?.trim()) x.push(`    <outcome>${cdata(targetCard.outcome.trim())}</outcome>`);
    x.push(`  </target_card>`);
    x.push(`</execution_slice>`);
    return x.join('\n');
  };

  const render = () => ({ markdownSlice: renderMarkdown(), xmlSlice: renderXml() });
  let { markdownSlice, xmlSlice } = render();
  if (options.budgetTokens !== undefined) {
    // Trim the farthest context first: constraints, dependencies, references, then root-most ancestors.
    const trimOrder = [...fullSiblings, ...fullChildren, ...indirectLinks, ...constraints, ...dependencies, ...explicitLinks, ...ancestorChain];
    for (const c of trimOrder) {
      if (Math.ceil(xmlSlice.length / 4) <= options.budgetTokens) break;
      const body = bodies.get(c.id) ?? '';
      if (body.length <= TRIMMED_BODY_CHARS) continue;
      bodies.set(c.id, trimBody(body));
      truncated.push(c.id);
      ({ markdownSlice, xmlSlice } = render());
    }
  }

  const charCount = xmlSlice.length;
  return {
    cardId,
    targetCard,
    ancestorChain,
    explicitLinks,
    indirectLinks,
    dependencies,
    constraints,
    siblings,
    children,
    backlinks,
    truncated,
    markdownSlice,
    xmlSlice,
    charCount,
    tokenEstimate: Math.ceil(charCount / 4),
    budgetTokens: options.budgetTokens,
    overBudget: options.budgetTokens !== undefined && Math.ceil(charCount / 4) > options.budgetTokens,
  };
}

/** Wraps text in CDATA, splitting any "]]>" so the body can never break out of the section. */
function cdata(text: string): string {
  return `<![CDATA[${text.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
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
  doc: { title: string; mode: string; cards: Record<string, CardNode>; preamble?: string },
  now: Date = new Date()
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
  if (doc.preamble?.trim()) {
    mdParts.push(`## Document Brief`, doc.preamble.trim(), '');
  }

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
      `- Card ID: \`${card.id}\`${card.parentId ? ` | Parent: \`${card.parentId}\`` : ' | Root Branch'}` +
        (isClaimActive(card, now) ? ` | Claimed by: ${card.owner}` : '') +
        (card.dependsOn?.length ? ` | Depends on: ${card.dependsOn.join(', ')}` : '')
    );
    if (card.body.trim()) {
      mdParts.push(`\n${card.body.trim()}`);
    } else {
      mdParts.push(`\n*(Empty card content)*`);
    }
    if (card.acceptance?.trim()) mdParts.push(`\n**Acceptance Criteria:**\n${card.acceptance.trim()}`);
    if (card.outcome?.trim()) mdParts.push(`\n**Outcome:** ${card.outcome.trim()}`);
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
  if (doc.preamble?.trim()) xmlParts.push(`  <document_brief>${cdata(doc.preamble.trim())}</document_brief>`);

  xmlParts.push(`  <linked_references count="${explicitLinks.length}">`);
  for (const ref of explicitLinks) {
    xmlParts.push(
      `    <reference id="${escapeXml(ref.id)}" status="${escapeXml(ref.status)}"${
        ref.role ? ` role="${escapeXml(ref.role)}"` : ''
      }>`
    );
    xmlParts.push(`      <title>${escapeXml(ref.title)}</title>`);
    xmlParts.push(`      <body>${cdata(ref.body.trim())}</body>`);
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
      }${isClaimActive(card, now) ? ` owner="${escapeXml(card.owner!)}"` : ''}${
        card.dependsOn?.length ? ` depends_on="${escapeXml(card.dependsOn.join(','))}"` : ''
      }>`
    );
    xmlParts.push(`      <title>${escapeXml(card.title)}</title>`);
    xmlParts.push(`      <body>${cdata(card.body.trim())}</body>`);
    if (card.acceptance?.trim()) xmlParts.push(`      <acceptance>${cdata(card.acceptance.trim())}</acceptance>`);
    if (card.outcome?.trim()) xmlParts.push(`      <outcome>${cdata(card.outcome.trim())}</outcome>`);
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
