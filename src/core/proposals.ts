/**
 * What a run proposes for the specification, one item per section.
 *
 * A run may edit specification files in its worktree. Comparing the file it started from with the
 * file it left gives the sections it changed, added and removed. Each is then set against the
 * author's text as it is now, because that is what accepting would replace.
 */
import { sectionSource } from './edit';
import { parseChapter } from './parse';
import { Chapter, Section } from './types';

export type ProposalKind = 'change' | 'add' | 'remove' | 'new-chapter' | 'remove-chapter';

/** One specification file a run changed: its text where the run started and where it ended. */
export interface ProposalFile {
  /** Chapter path inside the specification folder. */
  path: string;
  /** null when the run created the file. */
  base: string | null;
  /** null when the run deleted the file. */
  proposed: string | null;
}

export interface Proposal {
  /** Names the proposal within its run: `<path>#<section id>`, or the path for a whole chapter. */
  key: string;
  kind: ProposalKind;
  path: string;
  /** The section of the author's chapter this changes or removes; null for an addition or a whole chapter. */
  sectionId: string | null;
  title: string;
  /** The author's text now, without markers; '' when the proposal adds something. */
  current: string;
  /** The proposed text, without markers; '' when the proposal removes something. */
  proposed: string;
  /** For an addition or a new chapter: the text to write, markers included. */
  insert: string | null;
  /** For an addition: the section of the author's chapter it goes in front of; null puts it at the end. */
  beforeId: string | null;
  /** The author's text is no longer what the run started from, so accepting replaces their edit too. */
  edited: boolean;
}

export interface ProposalSet {
  proposals: Proposal[];
  /**
   * Chapters with changes that cannot be offered a section at a time: front matter or opening
   * text, reordered sections, or a chapter the author no longer has. Their file diff shows them.
   */
  beyond: string[];
}

const ownText = (chapter: Chapter, section: Section, end = section.ownEndLine): string => {
  let last = end - 1;
  while (last > section.headingLine && chapter.lines[last].trim() === '') last--;
  return chapter.lines.slice(section.headingLine, last + 1).join('\n');
};

/** A section with everything beneath it, as the editor would show each part: markers left out. */
/** A section and everything beneath it, as the text a removal proposal shows as the author's. */
export function subtreeSource(chapter: Chapter, section: Section): string {
  return chapter.sections
    .filter((s) => s.headingLine >= section.headingLine && s.headingLine < section.subtreeEndLine)
    .map((s) => sectionSource(chapter, s))
    .join('\n\n');
}

/** Everything in front of the first heading: front matter and opening text. */
function opening(chapter: Chapter): string {
  return chapter.lines
    .slice(0, chapter.sections[0]?.headingLine ?? chapter.lines.length)
    .join('\n')
    .trim();
}

function chapterProposals(file: ProposalFile, now: string, out: Proposal[]): boolean {
  const { path } = file;
  const base = file.base === null ? null : parseChapter({ path, content: file.base });
  const mine = parseChapter({ path, content: now });
  const theirs = parseChapter({ path, content: file.proposed ?? '' });
  const baseById = new Map((base?.sections ?? []).map((s) => [s.id, s]));
  const mineById = new Map(mine.sections.map((s) => [s.id, s]));
  const theirIds = new Set(theirs.sections.map((s) => s.id));
  let beyond = false;

  theirs.sections.forEach((section, index) => {
    const proposed = sectionSource(theirs, section);
    const before = baseById.get(section.id);
    if (before && sectionSource(base!, before) === proposed) return; // the run left it as it was
    const current = mineById.get(section.id);
    if (current) {
      const text = sectionSource(mine, current);
      if (text === proposed) return; // already the author's text
      out.push({
        key: `${path}#${section.id}`,
        kind: 'change',
        path,
        sectionId: section.id,
        title: section.title,
        current: text,
        proposed,
        insert: null,
        beforeId: null,
        edited: !before || text !== sectionSource(base!, before),
      });
    } else if (before) {
      beyond = true; // the run changed a section the author has since removed or renamed
    } else {
      const next = theirs.sections.slice(index + 1).find((s) => mineById.has(s.id));
      out.push({
        key: `${path}#${section.id}`,
        kind: 'add',
        path,
        sectionId: null,
        title: section.title,
        current: '',
        proposed,
        insert: ownText(theirs, section),
        beforeId: next?.id ?? null,
        edited: false,
      });
    }
  });

  for (const section of base?.sections ?? []) {
    if (theirIds.has(section.id)) continue;
    const current = mineById.get(section.id);
    if (!current) continue; // the author removed it as well
    const parent = section.parentId;
    if (parent !== null && !theirIds.has(parent) && mineById.has(parent)) continue; // goes with its parent
    const beneath = base!.sections.filter((s) => s.headingLine > section.headingLine && s.headingLine < section.subtreeEndLine);
    if (beneath.some((s) => theirIds.has(s.id))) {
      beyond = true; // the run kept what was beneath it, which removing the section here would not
      continue;
    }
    const text = subtreeSource(mine, current);
    out.push({
      key: `${path}#${section.id}`,
      kind: 'remove',
      path,
      sectionId: section.id,
      title: section.title,
      current: text,
      proposed: '',
      insert: null,
      beforeId: null,
      edited: text !== subtreeSource(base!, section),
    });
  }

  if (opening(theirs) !== opening(mine) && (!base || opening(theirs) !== opening(base))) beyond = true;
  // The sections all three versions share, in the run's order and in the author's.
  const shared = (chapter: Chapter) => chapter.sections.map((s) => s.id).filter((id) => theirIds.has(id) && mineById.has(id) && baseById.has(id));
  if (base && shared(theirs).join('\n') !== shared(base).join('\n') && shared(theirs).join('\n') !== shared(mine).join('\n')) beyond = true;
  return beyond;
}

/**
 * The proposals of a run, given the files it changed and the author's chapters as they are now.
 * A proposal the author's text already matches is not listed, so the list shrinks as they are accepted.
 */
export function listProposals(files: ProposalFile[], current: (path: string) => string | null): ProposalSet {
  const proposals: Proposal[] = [];
  const beyond: string[] = [];
  const whole = { sectionId: null, insert: null, beforeId: null } as const;
  for (const file of files) {
    const { path } = file;
    const now = current(path);
    if (file.proposed === null) {
      if (now !== null) {
        proposals.push({ ...whole, key: path, kind: 'remove-chapter', path, title: path, current: now, proposed: '', edited: now !== file.base });
      }
    } else if (now === null) {
      if (file.base === null) {
        const title = parseChapter({ path, content: file.proposed }).title;
        proposals.push({ ...whole, key: path, kind: 'new-chapter', path, title, current: '', proposed: file.proposed, insert: file.proposed, edited: false });
      } else {
        beyond.push(path); // the author deleted or renamed the chapter after the run started
      }
    } else if (now !== file.proposed && chapterProposals(file, now, proposals)) {
      beyond.push(path);
    }
  }
  return { proposals, beyond };
}
