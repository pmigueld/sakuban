import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  Chapter,
  Proposal,
  ProposalFile,
  Section,
  listProposals,
  parseChapter,
  sectionSource,
  subtreeSource,
} from '../../core';

function ownText(chapter: Chapter, section: Section, end = section.ownEndLine): string {
  let last = end - 1;
  while (last > section.headingLine && chapter.lines[last].trim() === '') last--;
  return chapter.lines.slice(section.headingLine, last + 1).join('\n');
}

function opening(chapter: Chapter): string {
  return chapter.lines
    .slice(0, chapter.sections[0]?.headingLine ?? chapter.lines.length)
    .join('\n')
    .trim();
}

function referenceChapterProposals(file: ProposalFile, now: string, out: Proposal[]): boolean {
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
    if (before && sectionSource(base!, before) === proposed) return;
    const current = mineById.get(section.id);
    if (current) {
      const text = sectionSource(mine, current);
      if (text === proposed) return;
      out.push({
        key: `${path}#${section.id}`,
        kind: 'change',
        path,
        sectionId: section.id,
        title: section.title,
        base: before ? sectionSource(base!, before) : '',
        current: text,
        proposed,
        insert: null,
        beforeId: null,
        edited: !before || text !== (before ? sectionSource(base!, before) : ''),
      });
    } else if (before) {
      beyond = true;
    } else {
      const next = theirs.sections.slice(index + 1).find((s) => mineById.has(s.id));
      out.push({
        key: `${path}#${section.id}`,
        kind: 'add',
        path,
        sectionId: null,
        title: section.title,
        base: '',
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
    if (!current) continue;
    const parent = section.parentId;
    if (parent !== null && !theirIds.has(parent) && mineById.has(parent)) continue;
    const beneath = base!.sections.filter((s) => s.headingLine > section.headingLine && s.headingLine < section.subtreeEndLine);
    if (beneath.some((s) => theirIds.has(s.id))) {
      beyond = true;
      continue;
    }
    const text = subtreeSource(mine, current);
    out.push({
      key: `${path}#${section.id}`,
      kind: 'remove',
      path,
      sectionId: section.id,
      title: section.title,
      base: subtreeSource(base!, section),
      current: text,
      proposed: '',
      insert: null,
      beforeId: null,
      edited: text !== subtreeSource(base!, section),
    });
  }

  if (opening(theirs) !== opening(mine) && (!base || opening(theirs) !== opening(base))) beyond = true;
  const shared = (chapter: Chapter) => chapter.sections.map((s) => s.id).filter((id) => theirIds.has(id) && mineById.has(id) && baseById.has(id));
  if (base && shared(theirs).join('\n') !== shared(base).join('\n') && shared(theirs).join('\n') !== shared(mine).join('\n')) beyond = true;
  return beyond;
}

function referenceProposals(files: ProposalFile[], current: (path: string) => string | null): { proposals: Proposal[]; beyond: string[] } {
  const proposals: Proposal[] = [];
  const beyond: string[] = [];
  const whole = { sectionId: null, insert: null, beforeId: null } as const;
  for (const file of files) {
    const { path } = file;
    const now = current(path);
    if (file.proposed === null) {
      if (now !== null) {
        proposals.push({ ...whole, key: path, kind: 'remove-chapter', path, title: path, base: file.base ?? '', current: now, proposed: '', edited: now !== file.base });
      }
    } else if (now === null) {
      if (file.base === null) {
        const title = parseChapter({ path, content: file.proposed }).title;
        proposals.push({ ...whole, key: path, kind: 'new-chapter', path, title, base: '', current: '', proposed: file.proposed, insert: file.proposed, edited: false });
      } else {
        beyond.push(path);
      }
    } else if (now !== file.proposed && referenceChapterProposals(file, now, proposals)) {
      beyond.push(path);
    }
  }
  return { proposals, beyond };
}

const LINES = [
  '# One',
  '# One <!-- section:id="one" -->',
  '## Two <!-- section:id="two" -->',
  '## Two <!-- section:id="two" status="done" -->',
  '### Three <!-- section:id="three" -->',
  '# Untitled',
  '',
  'text',
  '<!-- section:id="four" -->',
  '```',
  '---',
  'title: Chapter',
];

const chapterContent = fc.array(fc.constantFrom(...LINES), { maxLength: 8 }).map((lines) => lines.join('\n'));

const filePlan = fc.record({
  base: fc.option(chapterContent, { nil: null }),
  proposed: fc.option(chapterContent, { nil: null }),
  now: fc.option(chapterContent, { nil: null }),
});

describe('the proposals offered are the same however they are written down', () => {
  it('offers the same proposals, in the same order, for any three versions of any chapters', () => {
    fc.assert(
      fc.property(fc.array(filePlan, { maxLength: 3 }), (plans) => {
        const files: ProposalFile[] = plans.map((plan, index) => ({ path: `0${index + 1}-chapter.md`, base: plan.base, proposed: plan.proposed }));
        const now = new Map(files.map((file, index) => [file.path, plans[index].now]));
        const current = (path: string) => now.get(path) ?? null;
        expect(listProposals(files, current)).toEqual(referenceProposals(files, current));
      }),
      { numRuns: 120 }
    );
  });
});
