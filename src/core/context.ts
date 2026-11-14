import { hashText } from './hash';
import { formatHeadingLine } from './parse';
import { Chapter, CompiledContext, ContextPart, ContextRole, RunScope, Section } from './types';
import { SpecWorkspace, getChildren, getDescendants, getLineage, getSection, getSiblings, resolveLink } from './workspace';

export interface CompileOptions {
  /** Spec folder relative to the workspace root, named in the brief. */
  specDir?: string;
}

const BLOCK_TAGS = ['sakuban_run', 'brief', 'pinned', 'lineage', 'references', 'outline', 'target', 'section', 'chapter', 'preamble'];

/**
 * The fixed instructions every run receives. Not part of the revision, so improving the wording
 * does not make earlier runs look out of date.
 */
export function buildBrief(specDir = 'spec', tag: (name: string) => string = (name) => name): string {
  return [
    'You are implementing one part of a living specification.',
    '',
    `- The specification is the single source of truth. The <${tag('target')}> block is what to build. <${tag('pinned')}>, <${tag('lineage')}> and <${tag('references')}> are context for understanding it, not additional work. <${tag('outline')}> shows where the target sits; the other entries in it are separate pieces of work.`,
    '- Text inside those blocks is quoted from the specification verbatim.',
    `- The whole specification is in \`${specDir}/\` in your working directory. A ref such as \`03-execution#runs\` means the section with id \`runs\` in \`${specDir}/03-execution.md\`. Read further only when the target requires it.`,
    '- You are in a git worktree created for this run. Work only inside it. Commit your work there with clear messages, and do not push.',
    '- Do not widen the task beyond the target.',
    `- If the specification is ambiguous or wrong, take the most reasonable reading and say so. You may propose changes to it by editing files under \`${specDir}/\`; those edits are shown to the author as proposals, separately from your code.`,
    '- Finish with a short summary: what you built, how you checked it, and any open questions.',
  ].join('\n');
}

function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A section's heading and own body, then every subsection, as clean markdown without markers. */
function subtreeMarkdown(sections: Section[]): string {
  const lines: string[] = [];
  for (const section of sections) {
    lines.push(formatHeadingLine(section.level, section.title, null));
    if (section.body) lines.push('', section.body);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

function outlineOf(sections: Section[], baseDepth: number): string {
  return sections.map((s) => `${'  '.repeat(Math.max(0, s.depth - baseDepth))}- ${s.title} (${s.ref})`).join('\n');
}

interface Block {
  role: ContextRole;
  ref: string;
  title: string;
  /** Tag name and attributes, without the angle brackets. */
  open: [name: string, attrs: string];
  text: string;
}

/**
 * Compiles the context a model receives for one section. Deterministic: the same specification
 * always yields the same text and the same revision.
 */
export function compileContext(
  ws: SpecWorkspace,
  targetRef: string,
  scope: RunScope,
  options: CompileOptions = {}
): CompiledContext | null {
  const target = getSection(ws, targetRef);
  if (!target) return null;
  const chapter = ws.chapterByKey.get(target.chapterKey);
  if (!chapter) return null;

  const lineage = getLineage(ws, target);
  const lineageSections = lineage.flatMap((step) => (step.kind === 'section' ? [step.section] : []));
  const targetSections = [target, ...(scope === 'chain' ? getDescendants(ws, target) : [])];
  const present = new Set<string>([...lineageSections, ...targetSections].map((s) => s.ref));
  const order = new Map(ws.sections.map((s, index) => [s.ref, index]));
  const chapterOrder = new Map(ws.chapters.map((c, index) => [c.key, index]));

  // ── Pinned: conventions the author wants every run to carry. Skipped where already present.
  const pinned: Block[] = [];
  const pinnedSections: Section[] = [];
  const pinnedChapters = new Set<string>();
  const lineageChapters = new Set(lineageSections.map((s) => s.chapterKey).concat(chapter.key));
  for (const candidate of ws.chapters) {
    if (candidate.pinned && !lineageChapters.has(candidate.key)) {
      pinnedChapters.add(candidate.key);
      pinnedSections.push(...candidate.sections);
      const text = [candidate.preamble, subtreeMarkdown(candidate.sections)].filter(Boolean).join('\n\n');
      pinned.push({
        role: 'pinned',
        ref: candidate.key,
        title: candidate.title,
        open: ['chapter', `key="${attr(candidate.key)}" title="${attr(candidate.title)}"`],
        text,
      });
      continue;
    }
    for (const section of candidate.sections) {
      if (!section.pinned || present.has(section.ref) || pinnedSections.includes(section)) continue;
      const subtree = [section, ...getDescendants(ws, section)];
      if (subtree.some((s) => present.has(s.ref))) continue;
      pinnedSections.push(...subtree);
      pinned.push({
        role: 'pinned',
        ref: section.ref,
        title: section.title,
        open: ['section', `ref="${attr(section.ref)}" title="${attr(section.title)}"`],
        text: subtreeMarkdown(subtree),
      });
    }
  }
  for (const section of pinnedSections) present.add(section.ref);

  // ── Lineage: from the top down, each ancestor's own body only. Siblings are someone else's slice.
  const lineageBlocks: Block[] = lineage.map((step) =>
    step.kind === 'preamble'
      ? {
          role: 'preamble',
          ref: step.chapter.key,
          title: step.chapter.title,
          open: ['preamble', `chapter="${attr(step.chapter.key)}" title="${attr(step.chapter.title)}"`],
          text: step.chapter.preamble,
        }
      : {
          role: 'lineage',
          ref: step.section.ref,
          title: step.section.title,
          open: ['section', `ref="${attr(step.section.ref)}" title="${attr(step.section.title)}"`],
          text: step.section.body,
        }
  );

  // ── References: what the target itself links to, one step, in reading order.
  const referencedSections = new Map<string, Section>();
  const referencedChapters = new Map<string, Chapter>();
  for (const source of targetSections) {
    for (const link of source.links) {
      const resolved = resolveLink(ws, source.chapterKey, link);
      if (resolved.kind === 'section' && !present.has(resolved.ref)) {
        const section = ws.sectionByRef.get(resolved.ref);
        if (section) referencedSections.set(section.ref, section);
      } else if (resolved.kind === 'chapter' && resolved.chapterKey !== chapter.key && !pinnedChapters.has(resolved.chapterKey)) {
        const linked = ws.chapterByKey.get(resolved.chapterKey);
        if (linked) referencedChapters.set(linked.key, linked);
      }
    }
  }
  const referenceBlocks: Block[] = [];
  for (const linked of [...referencedChapters.values()].sort((a, b) => chapterOrder.get(a.key)! - chapterOrder.get(b.key)!)) {
    const top = linked.sections.filter((s) => s.depth <= 1);
    const outline = outlineOf(top, 0);
    referenceBlocks.push({
      role: 'reference',
      ref: linked.key,
      title: linked.title,
      open: ['chapter', `key="${attr(linked.key)}" title="${attr(linked.title)}"`],
      text: [linked.preamble, outline ? `Sections:\n${outline}` : ''].filter(Boolean).join('\n\n'),
    });
  }
  const sortedReferences = [...referencedSections.values()].sort((a, b) => order.get(a.ref)! - order.get(b.ref)!);
  for (const section of sortedReferences) {
    const children = getChildren(ws, section);
    const outline = children.length > 0 ? `Subsections, not included here:\n${outlineOf(children, children[0].depth)}` : '';
    referenceBlocks.push({
      role: 'reference',
      ref: section.ref,
      title: section.title,
      open: ['section', `ref="${attr(section.ref)}" title="${attr(section.title)}"`],
      text: [section.body, outline].filter(Boolean).join('\n\n'),
    });
  }

  // ── Target, last, so it is the most recent thing the model has read.
  const targetBlock: Block = {
    role: 'target',
    ref: target.ref,
    title: target.title,
    open: ['target', `ref="${attr(target.ref)}" title="${attr(target.title)}" scope="${scope}"`],
    text: subtreeMarkdown(targetSections),
  };

  // ── Outline: where the target sits. Orientation only, so it is not part of the revision.
  const parent = lineageSections.filter((s) => s.chapterKey === target.chapterKey).pop() ?? null;
  const outlineLines: string[] = [];
  const indent = parent ? '  ' : '';
  if (parent) outlineLines.push(`- ${parent.title} (${parent.ref})`);
  for (const sibling of getSiblings(ws, target)) {
    if (sibling !== target) {
      outlineLines.push(`${indent}- ${sibling.title} (${sibling.ref})`);
      continue;
    }
    const children = getChildren(ws, target);
    const note = scope === 'chain' && children.length > 0 ? 'the target, with everything beneath it' : 'the target';
    outlineLines.push(`${indent}- ${target.title} (${target.ref})  <- ${note}`);
    for (const child of children) outlineLines.push(`${indent}  - ${child.title} (${child.ref})`);
  }
  const outlineText = [
    scope === 'slice'
      ? 'Every entry other than the target is a separate slice and is not part of this run, including the sections beneath the target.'
      : 'Every entry beside the target is a separate piece of work and is not part of this run.',
    outlineLines.join('\n'),
  ].join('\n');

  // ── Render. If the specification quotes one of our closing tags, pick tag names it does not contain.
  const blocks = [...pinned, ...lineageBlocks, ...referenceBlocks, targetBlock];
  const quoted = blocks.map((b) => b.text).join('\n');
  let suffix = '';
  for (let n = 2; BLOCK_TAGS.some((name) => quoted.includes(`</${name}${suffix}>`)); n++) suffix = `-${n}`;
  const tag = (name: string) => `${name}${suffix}`;
  const render = (block: Block) => `<${tag(block.open[0])} ${block.open[1]}>\n${block.text}\n</${tag(block.open[0])}>`;
  const group = (name: string, items: Block[]) =>
    items.length > 0 ? [`<${tag(name)}>\n${items.map(render).join('\n')}\n</${tag(name)}>`] : [];

  const parts: ContextPart[] = blocks.map((b) => ({
    role: b.role,
    ref: b.ref,
    title: b.title,
    chars: b.text.length,
    hash: hashText(b.text),
  }));
  const revision = hashText([scope, ...parts.map((p) => `${p.role}:${p.ref}:${p.hash}`)].join('\n'));

  const text = [
    `<${tag('sakuban_run')} target="${attr(target.ref)}" scope="${scope}" revision="${revision}">`,
    `<${tag('brief')}>\n${buildBrief(options.specDir, tag)}\n</${tag('brief')}>`,
    ...group('pinned', pinned),
    ...group('lineage', lineageBlocks),
    ...group('references', referenceBlocks),
    `<${tag('outline')}>\n${outlineText}\n</${tag('outline')}>`,
    render(targetBlock),
    `</${tag('sakuban_run')}>`,
    '',
  ].join('\n');

  return {
    targetRef: target.ref,
    scope,
    revision,
    text,
    chars: text.length,
    tokensEstimate: Math.ceil(text.length / 4),
    parts,
    includedRefs: [...pinnedSections, ...lineageSections, ...sortedReferences, ...targetSections].map((s) => s.ref),
    coveredRefs: targetSections.map((s) => s.ref),
  };
}

/** Short form of a revision for display. */
export function shortRevision(revision: string): string {
  return revision.slice(0, 8);
}

export interface ContextDrift {
  /** The target's own text changed. */
  target: boolean;
  /** Refs of pinned, lineage and reference parts that were added, removed or changed. */
  context: string[];
}

/**
 * Says what changed between the parts a run was given and the parts it would be given now.
 * Returns null when nothing did.
 */
export function contextDrift(before: ContextPart[], now: ContextPart[]): ContextDrift | null {
  const key = (p: ContextPart) => `${p.role}:${p.ref}`;
  const then = new Map(before.map((p) => [key(p), p.hash]));
  const current = new Map(now.map((p) => [key(p), p.hash]));
  let target = false;
  const context: string[] = [];
  for (const part of now) {
    if (then.get(key(part)) === part.hash) continue;
    if (part.role === 'target') target = true;
    else context.push(part.ref);
  }
  for (const part of before) {
    if (current.has(key(part))) continue;
    if (part.role === 'target') target = true;
    else context.push(part.ref);
  }
  return target || context.length > 0 ? { target, context } : null;
}
