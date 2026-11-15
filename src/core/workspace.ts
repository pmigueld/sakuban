import { parseChapter, slugify } from './parse';
import { Chapter, LinkTarget, ResolvedLink, Section, SpecFileData } from './types';

export interface SpecWorkspace {
  /** Chapters in reading order. */
  chapters: Chapter[];
  chapterByKey: Map<string, Chapter>;
  sectionByRef: Map<string, Section>;
  /** Every section in reading order, across chapters. */
  sections: Section[];
}

/** Natural, deterministic path ordering: `2-foo` before `10-bar`, compared segment by segment. */
export function comparePaths(a: string, b: string): number {
  const as = a.toLowerCase().split('/');
  const bs = b.toLowerCase().split('/');
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    const diff = compareNatural(as[i], bs[i]);
    if (diff !== 0) return diff;
  }
  if (as.length !== bs.length) return as.length - bs.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNatural(a: string, b: string): number {
  const ax = a.match(/\d+|\D+/g) ?? [];
  const bx = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    const an = /^\d/.test(ax[i]);
    const bn = /^\d/.test(bx[i]);
    if (an && bn) {
      const diff = Number(ax[i]) - Number(bx[i]);
      if (diff !== 0) return diff;
    } else if (ax[i] !== bx[i]) {
      return ax[i] < bx[i] ? -1 : 1;
    }
  }
  return ax.length - bx.length;
}

export function buildWorkspace(files: SpecFileData[]): SpecWorkspace {
  const chapters = [...files].sort((a, b) => comparePaths(a.path, b.path)).map((file) => parseChapter(file));
  const chapterByKey = new Map<string, Chapter>();
  const sectionByRef = new Map<string, Section>();
  const sections: Section[] = [];
  for (const chapter of chapters) {
    chapterByKey.set(chapter.key, chapter);
    for (const section of chapter.sections) {
      sectionByRef.set(section.ref, section);
      sections.push(section);
    }
  }
  return { chapters, chapterByKey, sectionByRef, sections };
}

export function splitRef(ref: string): { chapterKey: string; sectionId: string | null } {
  const hash = ref.indexOf('#');
  if (hash === -1) return { chapterKey: ref, sectionId: null };
  return { chapterKey: ref.slice(0, hash), sectionId: ref.slice(hash + 1) || null };
}

export function getSection(ws: SpecWorkspace, ref: string | null | undefined): Section | null {
  return ref ? ws.sectionByRef.get(ref) ?? null : null;
}

export function sectionInChapter(chapter: Chapter, id: string): Section | null {
  return chapter.sections.find((s) => s.id === id) ?? null;
}

/** Ancestors from the top of the chapter down to the parent. */
export function getAncestors(ws: SpecWorkspace, section: Section): Section[] {
  const chain: Section[] = [];
  let parentId = section.parentId;
  while (parentId) {
    const parent = ws.sectionByRef.get(`${section.chapterKey}#${parentId}`);
    if (!parent) break;
    chain.unshift(parent);
    parentId = parent.parentId;
  }
  return chain;
}

/** Every section beneath `section`, in document order. */
export function getDescendants(ws: SpecWorkspace, section: Section): Section[] {
  const chapter = ws.chapterByKey.get(section.chapterKey);
  if (!chapter) return [];
  return chapter.sections.filter(
    (s) => s.headingLine > section.headingLine && s.headingLine < section.subtreeEndLine
  );
}

export function getChildren(ws: SpecWorkspace, section: Section): Section[] {
  return section.childIds
    .map((id) => ws.sectionByRef.get(`${section.chapterKey}#${id}`))
    .filter((s): s is Section => Boolean(s));
}

/** Sections sharing `section`'s parent, in document order (the section itself included). */
export function getSiblings(ws: SpecWorkspace, section: Section): Section[] {
  const chapter = ws.chapterByKey.get(section.chapterKey);
  if (!chapter) return [];
  return chapter.sections.filter((s) => s.parentId === section.parentId);
}

/** The three ways a link can name a chapter: full key, file name, file name without its numeric prefix. */
function chapterNames(key: string): string[] {
  const base = key.split('/').pop() ?? key;
  return [key, base, base.replace(/^\d+[-_. ]*/, '')];
}

function chapterAliases(key: string): string[] {
  return chapterNames(key).map((s) => s.toLowerCase());
}

/** The key, among `keys`, of the chapter a name refers to: full key first, then file name, then name without number. */
export function resolveChapterKey(keys: readonly string[], name: string): string | null {
  const wanted = name.trim().replace(/\.md$/i, '').toLowerCase();
  if (!wanted) return null;
  for (let rank = 0; rank < 3; rank++) {
    for (const key of keys) {
      if (chapterAliases(key)[rank] === wanted) return key;
    }
  }
  return null;
}

/** Finds a chapter by full key, file name, or file name without its numeric prefix. */
export function resolveChapter(ws: SpecWorkspace, name: string): Chapter | null {
  const key = resolveChapterKey(
    ws.chapters.map((chapter) => chapter.key),
    name
  );
  return key === null ? null : (ws.chapterByKey.get(key) ?? null);
}

/**
 * What a link's chapter name becomes when the chapter `fromKey` is renamed to `toKey`, or null
 * when the name does not refer to that chapter. `keys` are the chapters before the rename. The
 * author's way of naming it is kept (full key, file name, or name without its number, with or
 * without `.md`) unless that would now point at another chapter, in which case the full key is used.
 */
export function renamedChapterName(keys: readonly string[], name: string, fromKey: string, toKey: string): string | null {
  if (resolveChapterKey(keys, name) !== fromKey) return null;
  const core = name.trim();
  const lead = name.slice(0, name.length - name.trimStart().length);
  const trail = name.slice(name.trimEnd().length);
  const extension = /\.md$/i.exec(core)?.[0] ?? '';
  const rank = chapterAliases(fromKey).indexOf(core.slice(0, core.length - extension.length).toLowerCase());
  const after = keys.map((key) => (key === fromKey ? toKey : key));
  const sameForm = chapterNames(toKey)[Math.max(rank, 0)];
  const next = sameForm && resolveChapterKey(after, sameForm) === toKey ? sameForm : toKey;
  return `${lead}${next}${extension}${trail}`;
}

function toSection(section: Section): ResolvedLink {
  return { kind: 'section', ref: section.ref, chapterKey: section.chapterKey, sectionId: section.id };
}

/** One match resolves, several are ambiguous, none is undefined so the caller can try the next rule. */
function pick(matches: Section[]): ResolvedLink | undefined {
  if (matches.length === 1) return toSection(matches[0]);
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches.map((s) => s.ref) };
  return undefined;
}

/**
 * Finds the section a fragment names inside one chapter: by id first, then by heading text
 * (so `[[file#Heading Text]]`, the form Obsidian writes, resolves too).
 */
function resolveFragment(chapter: Chapter, fragment: string): ResolvedLink | undefined {
  const byId = sectionInChapter(chapter, fragment);
  if (byId) return toSection(byId);
  const slug = slugify(fragment);
  return pick(chapter.sections.filter((s) => slugify(s.title) === slug));
}

/**
 * Resolves a wikilink written in `fromChapterKey`. A link that could mean more than one section is
 * reported as ambiguous rather than resolved by guessing.
 */
export function resolveLink(ws: SpecWorkspace, fromChapterKey: string, link: LinkTarget): ResolvedLink {
  if (link.chapter) {
    const chapter = resolveChapter(ws, link.chapter);
    if (!chapter) return { kind: 'broken' };
    if (!link.sectionId) return { kind: 'chapter', chapterKey: chapter.key };
    return resolveFragment(chapter, link.sectionId) ?? { kind: 'broken' };
  }
  if (!link.sectionId) return { kind: 'broken' };
  const here = ws.chapterByKey.get(fromChapterKey);
  const local = here && resolveFragment(here, link.sectionId);
  if (local) return local;
  return pick(ws.sections.filter((s) => s.id === link.sectionId)) ?? { kind: 'broken' };
}

/**
 * Finds the section a stored ref points at now. Falls back to the only section carrying the same
 * id anywhere, which is what a ref becomes after its chapter is renamed or the section is moved.
 */
export function resolveStoredRef(ws: SpecWorkspace, ref: string): Section | null {
  const exact = ws.sectionByRef.get(ref);
  if (exact) return exact;
  const { sectionId } = splitRef(ref);
  if (!sectionId) return null;
  const moved = ws.sections.filter((s) => s.id === sectionId && s.hasMarker);
  return moved.length === 1 ? moved[0] : null;
}

export type LineageStep = { kind: 'preamble'; chapter: Chapter } | { kind: 'section'; section: Section };

/** The section a chapter continues, from its `parent` frontmatter. */
export function chapterParent(ws: SpecWorkspace, chapter: Chapter): Section | null {
  if (!chapter.parent) return null;
  const resolved = resolveLink(ws, chapter.key, chapter.parent);
  if (resolved.kind !== 'section' || resolved.chapterKey === chapter.key) return null;
  return ws.sectionByRef.get(resolved.ref) ?? null;
}

/**
 * Everything above a section, from the top down: its chapter's parent chain (when the chapter
 * declares a `parent`), the chapter preamble, then its ancestors within the chapter.
 */
export function getLineage(ws: SpecWorkspace, section: Section): LineageStep[] {
  const seen = new Set<string>();
  const walk = (s: Section): LineageStep[] => {
    const chapter = ws.chapterByKey.get(s.chapterKey);
    if (!chapter || seen.has(chapter.key)) return [];
    seen.add(chapter.key);
    const steps: LineageStep[] = [];
    const parent = chapterParent(ws, chapter);
    if (parent && !seen.has(parent.chapterKey)) {
      steps.push(...walk(parent), { kind: 'section', section: parent });
    }
    if (chapter.preamble) steps.push({ kind: 'preamble', chapter });
    for (const ancestor of getAncestors(ws, s)) steps.push({ kind: 'section', section: ancestor });
    return steps;
  };
  return walk(section);
}

/** For every section ref, the refs of the sections that link to it. */
export function computeBacklinks(ws: SpecWorkspace): Map<string, string[]> {
  const backlinks = new Map<string, string[]>();
  for (const section of ws.sections) {
    for (const link of section.links) {
      const resolved = resolveLink(ws, section.chapterKey, link);
      if (resolved.kind !== 'section' || resolved.ref === section.ref) continue;
      const list = backlinks.get(resolved.ref) ?? [];
      if (!list.includes(section.ref)) list.push(section.ref);
      backlinks.set(resolved.ref, list);
    }
  }
  return backlinks;
}

export type NavDirection = 'prev' | 'next' | 'parent' | 'child';

/** Keyboard navigation over the whole document. Returns the ref to select, or null to stay put. */
export function navigate(ws: SpecWorkspace, fromRef: string | null, direction: NavDirection): string | null {
  if (ws.sections.length === 0) return null;
  const current = getSection(ws, fromRef);
  if (!current) return ws.sections[0].ref;
  const index = ws.sections.indexOf(current);
  switch (direction) {
    case 'prev':
      return index > 0 ? ws.sections[index - 1].ref : null;
    case 'next':
      return index < ws.sections.length - 1 ? ws.sections[index + 1].ref : null;
    case 'parent':
      return current.parentId ? `${current.chapterKey}#${current.parentId}` : null;
    case 'child':
      return current.childIds.length > 0 ? `${current.chapterKey}#${current.childIds[0]}` : null;
  }
}
