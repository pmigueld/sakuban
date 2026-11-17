/**
 * Lossless edits. Every function takes a parsed chapter and returns the new file content, produced
 * by splicing the original text. Bytes outside the edited range are never touched, so a chapter
 * that is opened and saved without changes is identical on disk.
 */
import { WIKILINK_RE, fencedLines, formatHeadingLine, formatMarker, parseChapter, parseHeadingLine, parseMarker } from './parse';
import { Chapter, Section, SectionMarker, SectionStatus } from './types';

/**
 * Start offset of every line, plus a sentinel equal to the content length. The first line starts
 * after a byte-order mark, matching how the parser numbers lines.
 */
function lineStarts(content: string): number[] {
  const starts = [content.charCodeAt(0) === 0xfeff ? 1 : 0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) starts.push(i + 1);
  }
  starts.push(content.length);
  return starts;
}

function splice(content: string, start: number, end: number, replacement: string): string {
  return content.slice(0, start) + replacement + content.slice(end);
}

/** Last line of the section's own range that has text on it (the heading line at minimum). */
function lastContentLine(chapter: Chapter, section: Section): number {
  let last = section.ownEndLine - 1;
  while (last > section.headingLine && chapter.lines[last].trim() === '') last--;
  return last;
}

function stripMarker(line: string): string {
  const found = parseMarker(line);
  if (!found) return line;
  return (line.slice(0, found.index).trimEnd() + line.slice(found.index + found.length)).trimEnd();
}

function withMarker(line: string, marker: SectionMarker): string {
  return `${stripMarker(line)} ${formatMarker(marker)}`;
}

function newMarker(section: Section, status: SectionStatus | null = null): SectionMarker {
  return { prefix: 'section', id: section.id, status, extra: [] };
}

function toLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  return lines;
}

/** The section as shown in the editor: its heading line without the marker, then its own body. */
export function sectionSource(chapter: Chapter, section: Section): string {
  const last = lastContentLine(chapter, section);
  return [stripMarker(chapter.lines[section.headingLine]), ...chapter.lines.slice(section.headingLine + 1, last + 1)].join(
    '\n'
  );
}

/**
 * Replaces a section's heading and own body with edited source. The section's marker is carried
 * over; if the section had none and its title changed, a marker with the old id is stamped so
 * links and run records that point at it keep working.
 */
export function replaceSectionSource(chapter: Chapter, section: Section, newSource: string): string {
  const starts = lineStarts(chapter.content);
  const start = starts[section.headingLine];
  const lines = toLines(newSource);

  if (lines.length === 0) {
    return splice(chapter.content, start, starts[section.ownEndLine], '');
  }
  if (lines.join('\n') === sectionSource(chapter, section)) return chapter.content;

  const heading = parseHeadingLine(lines[0]);
  if (heading && !heading.marker) {
    if (section.marker) {
      lines[0] = withMarker(lines[0], section.marker);
    } else if (heading.title !== section.title) {
      lines[0] = withMarker(lines[0], newMarker(section));
    }
  }

  const last = lastContentLine(chapter, section);
  const end = starts[last] + chapter.lines[last].length;
  return splice(chapter.content, start, end, lines.join(chapter.eol));
}

function rewriteHeadingLine(chapter: Chapter, section: Section, line: string): string {
  const starts = lineStarts(chapter.content);
  const start = starts[section.headingLine];
  return splice(chapter.content, start, start + chapter.lines[section.headingLine].length, line);
}

/** Sets or clears a section's status. Writes a marker if the section has none. */
export function setSectionStatus(chapter: Chapter, section: Section, status: SectionStatus | null): string {
  if (section.status === status) return chapter.content;
  if (!section.marker && status === null) return chapter.content;
  // A valid status replaces an unrecognised one that was being carried along as an ordinary attribute.
  const marker = section.marker
    ? { ...section.marker, status, extra: status ? section.marker.extra.filter(([name]) => name !== 'status') : section.marker.extra }
    : newMarker(section, status);
  return rewriteHeadingLine(chapter, section, withMarker(chapter.lines[section.headingLine], marker));
}

/** Makes the section's id explicit so it survives a later rename. No-op when it already is. */
export function ensureSectionMarker(chapter: Chapter, section: Section): string {
  if (section.marker) return chapter.content;
  return rewriteHeadingLine(chapter, section, withMarker(chapter.lines[section.headingLine], newMarker(section)));
}

export interface InsertOptions {
  /** Section to insert after (after its whole subtree). null appends to the end of the chapter. */
  after: Section | null;
  /** Insert as the last subsection of `after` instead of as its next sibling. */
  asChild?: boolean;
  /** Insert in front of this section, at its level. `after` is then ignored. */
  before?: Section | null;
  title?: string;
  /** Heading level when `after` is null. */
  level?: number;
}

export interface InsertResult {
  content: string;
  /** Line index of the new heading in `content`. */
  headingLine: number;
}

export function insertSection(chapter: Chapter, options: InsertOptions): InsertResult {
  const { after, before: ahead = null, asChild = false, title = 'New section' } = options;
  const eol = chapter.eol;
  const starts = lineStarts(chapter.content);
  const insertLine = ahead ? ahead.headingLine : after ? after.subtreeEndLine : chapter.lines.length;
  const level = ahead
    ? ahead.level
    : after
      ? Math.min(asChild ? after.level + 1 : after.level, 6)
      : Math.min(Math.max(options.level ?? 1, 1), 6);

  const offset = starts[insertLine];
  const before = chapter.content.slice(0, offset);
  const rest = chapter.content.slice(offset);

  let lead = '';
  if (before.length > 0) {
    if (!before.endsWith('\n')) lead += eol;
    if (!/\n\r?\n$/.test(before + lead) && before.trim() !== '') lead += eol;
  }
  const heading = formatHeadingLine(level, title, null);
  let tail = eol;
  if (rest.length > 0 && !/^\r?\n/.test(rest)) tail += eol;

  const content = before + lead + heading + tail + rest;
  const headingOffset = before.length + lead.length;
  let headingLine = 0;
  for (let i = 0; i < headingOffset; i++) {
    if (content.charCodeAt(i) === 10) headingLine++;
  }
  return { content, headingLine };
}

/** Removes a section together with all its subsections. */
export function deleteSection(chapter: Chapter, section: Section): string {
  const starts = lineStarts(chapter.content);
  return splice(chapter.content, starts[section.headingLine], starts[section.subtreeEndLine], '');
}

/**
 * Swaps a section (with its subsections) with its previous or next sibling.
 * Returns null when there is no sibling in that direction.
 */
export function moveSection(chapter: Chapter, section: Section, direction: 'up' | 'down'): string | null {
  const siblings = chapter.sections.filter((s) => s.parentId === section.parentId);
  const index = siblings.indexOf(section);
  const other = siblings[direction === 'up' ? index - 1 : index + 1];
  if (!other) return null;

  const [first, second] = direction === 'up' ? [other, section] : [section, other];
  const starts = lineStarts(chapter.content);
  const aStart = starts[first.headingLine];
  const bStart = starts[second.headingLine];
  const bEnd = starts[second.subtreeEndLine];
  const eol = chapter.eol;

  let a = chapter.content.slice(aStart, bStart);
  let b = chapter.content.slice(bStart, bEnd);

  // `b` moves in front of `a`: it must end with a blank line to stay separated from it.
  if (!b.endsWith('\n')) b += eol;
  if (!/\n\r?\n$/.test(b)) b += eol;
  // `a` becomes the tail. If that is the end of the file, keep the file's original ending.
  if (bEnd === chapter.content.length) {
    a = a.replace(/(\r?\n)+$/, '') + (chapter.content.endsWith('\n') ? eol : '');
  }
  return splice(chapter.content, aStart, bEnd, b + a);
}

/**
 * Promotes (-1) or demotes (+1) a section and all its subsections by one heading level.
 * Returns null when any heading would leave the range 1 to 6.
 */
export function shiftSectionLevel(chapter: Chapter, section: Section, delta: 1 | -1): string | null {
  const subtree = chapter.sections.filter(
    (s) => s.headingLine >= section.headingLine && s.headingLine < section.subtreeEndLine
  );
  if (subtree.some((s) => s.level + delta < 1 || s.level + delta > 6)) return null;

  const starts = lineStarts(chapter.content);
  let content = chapter.content;
  for (const s of [...subtree].reverse()) {
    const line = chapter.lines[s.headingLine];
    const shifted = line.replace(/^( {0,3})#{1,6}/, (_m, indent: string) => indent + '#'.repeat(s.level + delta));
    const start = starts[s.headingLine];
    content = splice(content, start, start + line.length, shifted);
  }
  return content;
}

/** Where a section is put relative to another: in front of it, after it and its subsections, or as its last subsection. */
export type Placement = 'before' | 'after' | 'child';

/** Why a section cannot be put somewhere. */
export type Refusal = 'same-place' | 'into-itself' | 'too-deep' | 'unsafe';

/** One sentence for each refusal, for whoever has to tell the author. */
export const REFUSAL_TEXT: Record<Refusal, string> = {
  'same-place': 'The section is already there.',
  'into-itself': 'A section cannot go inside itself.',
  'too-deep': 'That would put a heading below level 6, the deepest Markdown has.',
  'unsafe': 'That move would have changed other sections, so it was not made.',
};

export interface RelocationPlan {
  /** The heading level the section takes there. Its subsections keep their depth beneath it. */
  level: number;
  /** How far every heading in the section's subtree moves: negative is towards level 1. */
  delta: number;
  /** The id of the section it ends up beneath, or null at the top of the chapter. */
  parentId: string | null;
}

export interface Relocation extends RelocationPlan {
  content: string;
  /** Line index of the moved heading in `content`. */
  headingLine: number;
}

/** The line, in the chapter as it is, that a placement puts the section in front of. */
function insertionLine(target: Section, placement: Placement): number {
  return placement === 'before' ? target.headingLine : target.subtreeEndLine;
}

/**
 * Where a section would land, or why it cannot go there. Nothing is computed but the plan, so it is
 * cheap enough to ask on every movement of a pointer. `relocateSection` makes the same decision.
 */
export function relocationPlan(chapter: Chapter, section: Section, target: Section, placement: Placement): RelocationPlan | { refused: Refusal } {
  const inside = target.headingLine >= section.headingLine && target.headingLine < section.subtreeEndLine;
  if (inside) return { refused: target === section && placement !== 'child' ? 'same-place' : 'into-itself' };

  const level = placement === 'child' ? target.level + 1 : target.level;
  const delta = level - section.level;
  const subtree = chapter.sections.filter((s) => s.headingLine >= section.headingLine && s.headingLine < section.subtreeEndLine);
  if (subtree.some((s) => s.level + delta > 6 || s.level + delta < 1)) return { refused: 'too-deep' };

  const line = insertionLine(target, placement);
  const lands = line >= section.subtreeEndLine ? line - (section.subtreeEndLine - section.headingLine) : line;
  if (lands === section.headingLine && delta === 0) return { refused: 'same-place' };

  return { level, delta, parentId: placement === 'child' ? target.id : target.parentId };
}

/**
 * Moves a section and all its subsections to another place in the same chapter: in front of
 * `target`, after it and its subsections, or as its last subsection. Every heading in the moved
 * subtree changes level by the same amount, so the subtree keeps its shape, and the lines move
 * verbatim, markers and ids with them. The result is parsed again before it is returned: if the
 * section did not land where the plan says, or any other section changed parent or level, the
 * move is refused rather than written.
 */
export function relocateSection(chapter: Chapter, section: Section, target: Section, placement: Placement): Relocation | { refused: Refusal } {
  const plan = relocationPlan(chapter, section, target, placement);
  if ('refused' in plan) return plan;

  const eol = chapter.eol;
  const shifted = plan.delta === 0 ? chapter.content : shiftLevels(chapter, section, plan.delta);
  const starts = lineStarts(shifted);
  const blockStart = starts[section.headingLine];
  const blockEnd = starts[section.subtreeEndLine];
  const block = shifted.slice(blockStart, blockEnd).replace(/(\r?\n)+$/, '');

  // Take the subtree out. At the end of the file the blank lines in front of it go too, and the
  // file keeps the ending it had.
  let rest = shifted.slice(0, blockStart) + shifted.slice(blockEnd);
  const endsWithNewline = chapter.content.endsWith('\n');
  if (blockEnd === shifted.length) rest = rest.replace(/(\r?\n)+$/, '') + (endsWithNewline && rest.trim() !== '' ? eol : '');

  const line = insertionLine(target, placement);
  const lands = line >= section.subtreeEndLine ? line - (section.subtreeEndLine - section.headingLine) : line;
  const restStarts = lineStarts(rest);
  const offset = lands < restStarts.length - 1 ? restStarts[lands] : rest.length;
  const head = rest.slice(0, offset);
  const tail = rest.slice(offset);

  let lead = '';
  if (head.length > 0) {
    if (!head.endsWith('\n')) lead += eol;
    if (head.trim() !== '' && !/\n\r?\n$/.test(head + lead)) lead += eol;
  }
  let after = '';
  if (tail.length > 0) {
    after = eol;
    if (!/^\r?\n/.test(tail)) after += eol;
  } else if (endsWithNewline) {
    after = eol;
  }

  const content = head + lead + block + after + tail;
  let headingLine = 0;
  for (let i = 0, end = head.length + lead.length; i < end; i++) {
    if (content.charCodeAt(i) === 10) headingLine++;
  }

  if (!landedAsPlanned(chapter, parseChapter({ path: chapter.path, content }), section, plan, headingLine)) return { refused: 'unsafe' };
  return { ...plan, content, headingLine };
}

/** Changes the heading level of a section and its subsections by `delta`, which the caller has checked. */
function shiftLevels(chapter: Chapter, section: Section, delta: number): string {
  const subtree = chapter.sections.filter((s) => s.headingLine >= section.headingLine && s.headingLine < section.subtreeEndLine);
  const starts = lineStarts(chapter.content);
  let content = chapter.content;
  for (const s of [...subtree].reverse()) {
    const line = chapter.lines[s.headingLine];
    const shifted = line.replace(/^( {0,3})#{1,6}/, (_m, indent: string) => indent + '#'.repeat(s.level + delta));
    const start = starts[s.headingLine];
    content = splice(content, start, start + line.length, shifted);
  }
  return content;
}

/**
 * The moved section sits at `headingLine` with the planned level and parent, its subsections came
 * with it, and every other section kept its title, level and parent.
 */
function landedAsPlanned(before: Chapter, after: Chapter, section: Section, plan: RelocationPlan, headingLine: number): boolean {
  const moved = after.sections.find((s) => s.headingLine === headingLine);
  if (!moved || moved.title !== section.title || moved.level !== plan.level) return false;
  const parentTitle = (chapter: Chapter, id: string | null) => (id === null ? null : (chapter.sections.find((s) => s.id === id)?.title ?? undefined));
  if (parentTitle(after, moved.parentId) !== parentTitle(before, plan.parentId)) return false;
  if (after.sections.length !== before.sections.length) return false;

  // Compare everything by title and shape, since a derived id can change when order does.
  const inSubtree = (s: Section) => s.headingLine >= section.headingLine && s.headingLine < section.subtreeEndLine;
  const shape = (chapter: Chapter, s: Section) => `${s.title}\u0000${parentTitle(chapter, s.parentId)}`;
  const movedSubtree = after.sections.filter((s) => s.headingLine >= moved.headingLine && s.headingLine < moved.subtreeEndLine);
  const wanted = before.sections.filter(inSubtree);
  if (movedSubtree.length !== wanted.length) return false;
  if (movedSubtree.some((s, i) => s.title !== wanted[i].title || s.level !== wanted[i].level + plan.delta)) return false;

  const others = (chapter: Chapter, list: Section[]) => list.map((s) => `${shape(chapter, s)}\u0000${s.level}`).sort();
  const outside = before.sections.filter((s) => !inSubtree(s));
  const outsideAfter = after.sections.filter((s) => !(s.headingLine >= moved.headingLine && s.headingLine < moved.subtreeEndLine));
  const a = others(before, outside);
  const b = others(after, outsideAfter);
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Starting content for a new chapter. */
export function newChapterContent(title: string): string {
  return `# ${title.trim() || 'Untitled'}\n`;
}

/**
 * Checks that an edit to one section left every other section in the chapter intact. An unclosed
 * code fence or comment in the edited text would otherwise swallow the headings that follow it.
 * Returns the titles of the sections that would be lost or altered; empty when the edit is safe.
 */
export function structuralDamage(before: Chapter, after: Chapter, editedId: string): string[] {
  const index = before.sections.findIndex((s) => s.id === editedId);
  if (index === -1) return [];
  const same = (a: Section | undefined, b: Section | undefined) => Boolean(a && b && a.id === b.id && a.level === b.level);
  const damaged: string[] = [];
  for (let i = 0; i < index; i++) {
    if (!same(before.sections[i], after.sections[i])) damaged.push(before.sections[i].title);
  }
  const following = before.sections.slice(index + 1);
  const offset = after.sections.length - following.length;
  following.forEach((section, i) => {
    if (!same(section, after.sections[offset + i])) damaged.push(section.title);
  });
  return damaged;
}

/**
 * Inserts ready-made section text in front of `before`, or at the end of the chapter, with a blank
 * line on either side. The text keeps its own heading level and marker.
 */
export function insertSource(chapter: Chapter, before: Section | null, source: string): string {
  const eol = chapter.eol;
  const offset = lineStarts(chapter.content)[before ? before.headingLine : chapter.lines.length];
  const head = chapter.content.slice(0, offset);
  const rest = chapter.content.slice(offset);
  let lead = '';
  if (head.length > 0) {
    if (!head.endsWith('\n')) lead += eol;
    if (!/\n\r?\n$/.test(head + lead) && head.trim() !== '') lead += eol;
  }
  const text = source.replace(/\s+$/, '').replace(/\r?\n/g, eol);
  let tail = eol;
  if (rest.length > 0 && !/^\r?\n/.test(rest)) tail += eol;
  return head + lead + text + tail + rest;
}

/**
 * Rewrites the chapter part of wikilinks. `rename` is given the chapter name as written and returns
 * what to write instead, or null to leave that link alone. Fragments, labels, code and comments are
 * not touched, and neither is any line without a rewritten link.
 */
export function rewriteLinkChapters(content: string, rename: (chapter: string) => string | null): string {
  const lines = content.split('\n');
  const skipped = fencedLines(lines);
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (skipped[i] || !line.includes('[[')) continue;
    // Inline code is blanked, not removed, so a match's position is its position in the line.
    const masked = line.replace(/(`+)[^`]*?\1/g, (code) => '\0'.repeat(code.length));
    let out = '';
    let last = 0;
    for (const match of masked.matchAll(WIKILINK_RE)) {
      const chapter = match[1];
      if (!chapter.trim()) continue;
      const next = rename(chapter);
      if (next === null || next === chapter) continue;
      const start = (match.index ?? 0) + 2;
      out += line.slice(last, start) + next;
      last = start + chapter.length;
    }
    if (last > 0) {
      lines[i] = out + line.slice(last);
      changed = true;
    }
  }
  return changed ? lines.join('\n') : content;
}
