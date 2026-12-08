import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  Chapter,
  HeadingDepthError,
  NEW_SECTION_TITLE,
  Section,
  SectionStatus,
  deleteSection,
  ensureSectionMarker,
  insertSection,
  keepsItsSections,
  moveSection,
  parseChapter,
  replaceSectionSource,
  sectionSource,
  setSectionStatus,
  shiftSectionLevel,
  structuralDamage,
} from '../../core';
import { EDIT_LINES, chapterContents, crlf, parseContent, specFromPlans, specPlansArbitrary } from './coreArbitraries';

const ALPHABET = EDIT_LINES;
const MAX_LINES = 4;
const CONTENTS = chapterContents(ALPHABET, MAX_LINES);
const DOCS = CONTENTS.map((content) => parseContent(content));
const SMALL_DOCS = chapterContents(ALPHABET, 3).map((content) => parseContent(content));
const EDIT_RUNS = 120;

function offsets(content: string): number[] {
  const starts = [content.charCodeAt(0) === 0xfeff ? 1 : 0];
  for (let i = 0; i < content.length; i += 1) if (content.charCodeAt(i) === 10) starts.push(i + 1);
  starts.push(content.length);
  return starts;
}

function lastContentLine(chapter: Chapter, section: Section): number {
  let last = section.ownEndLine - 1;
  while (last > section.headingLine && chapter.lines[last].trim() === '') last -= 1;
  return last;
}

function subtreeOf(chapter: Chapter, section: Section): Section[] {
  return chapter.sections.filter((other) => other.headingLine >= section.headingLine && other.headingLine < section.subtreeEndLine);
}

function markedIds(chapter: Chapter): string[] {
  return chapter.sections.filter((section) => section.hasMarker).map((section) => section.marker!.id).sort();
}

function chapterEndsOpen(content: string): boolean {
  return !parseContent(`${content}\n# Sentinel ending`).sections.some((section) => section.title === 'Sentinel ending');
}

function sources(chapter: Chapter, sections: readonly Section[]): string[] {
  return sections.map((section) => sectionSource(chapter, section));
}

function vocabulary(chapter: Chapter, sections: readonly Section[]): string[][] {
  return sections.map((section) => [section.title, String(section.level), sectionSource(chapter, section)]);
}


const TIMEOUT = 30_000;

describe('edit invariants', () => {
  it(`enumerates every chapter of up to ${MAX_LINES} lines from the ${ALPHABET.length}-line edit alphabet, ${CONTENTS.length} in all`, { timeout: TIMEOUT }, () => {
    const expected = Array.from({ length: MAX_LINES + 1 }, (_, power) => ALPHABET.length ** power).reduce((sum, count) => sum + count, 0);
    expect(CONTENTS.length).toBe(expected);
  });

  it('writing back the source a section was read from returns the same chapter byte for byte', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        if (replaceSectionSource(chapter, section, sectionSource(chapter, section)) !== chapter.content) violations.push(chapter.content);
      }
    }
    expect(violations).toEqual([]);
  });

  it('a body-only edit splices only the bytes from its heading to its last line of body', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      chapter.sections.forEach((section, index) => {
        const next = `${sectionSource(chapter, section)}\n\nappended line`;
        const out = replaceSectionSource(chapter, section, next);
        const starts = offsets(chapter.content);
        const last = lastContentLine(chapter, section);
        const start = starts[section.headingLine];
        const end = starts[last] + chapter.lines[last].length;
        if (out.slice(0, start) !== chapter.content.slice(0, start)) violations.push(`prefix ${chapter.content}`);
        if (!out.endsWith(chapter.content.slice(end))) violations.push(`suffix ${chapter.content}`);
        const after = parseContent(out);
        const edited = after.sections[index];
        if (!edited || sectionSource(after, edited) !== next) violations.push(`edited ${chapter.content}`);
        const others = after.sections.filter((_, position) => position !== index);
        if (JSON.stringify(vocabulary(after, others)) !== JSON.stringify(vocabulary(chapter, chapter.sections.filter((_, position) => position !== index)))) {
          violations.push(`others ${chapter.content}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('renaming a section keeps every id, level and title, its own included, and no other section’s source', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      chapter.sections.forEach((section, index) => {
        const lines = sectionSource(chapter, section).split('\n');
        lines[0] = `${'#'.repeat(section.level)} Renamed ${index}`;
        const out = replaceSectionSource(chapter, section, lines.join('\n'));
        const after = parseContent(out);
        if (after.sections.length !== chapter.sections.length) {
          violations.push(`count ${chapter.content}`);
          return;
        }
        after.sections.forEach((now, position) => {
          const before = chapter.sections[position];
          if (now.id !== before.id || now.level !== before.level) violations.push(`identity ${chapter.content}`);
          if (position === index) {
            if (now.title !== `Renamed ${index}`) violations.push(`title ${chapter.content}`);
          } else if (now.title !== before.title || sectionSource(after, now) !== sectionSource(chapter, before)) {
            violations.push(`other ${chapter.content}`);
          }
        });
      });
    }
    expect(violations).toEqual([]);
  });

  it('deleting a section removes its whole subtree and leaves every other section’s source alone', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        const out = deleteSection(chapter, section);
        const starts = offsets(chapter.content);
        if (out !== chapter.content.slice(0, starts[section.headingLine]) + chapter.content.slice(starts[section.subtreeEndLine])) {
          violations.push(`splice ${chapter.content}`);
        }
        const removed = new Set(subtreeOf(chapter, section).map((other) => other.headingLine));
        const expected = chapter.sections.filter((other) => !removed.has(other.headingLine));
        const after = parseContent(out);
        if (JSON.stringify(vocabulary(after, after.sections)) !== JSON.stringify(vocabulary(chapter, expected))) {
          violations.push(`remaining ${chapter.content}`);
        }
        if (after.sections.some((now, position) => JSON.stringify(now.marker) !== JSON.stringify(expected[position].marker))) {
          violations.push(`markers ${chapter.content}`);
        }
        const remaining = markedIds(chapter);
        for (const other of subtreeOf(chapter, section)) {
          if (other.hasMarker) remaining.splice(remaining.indexOf(other.marker!.id), 1);
        }
        if (JSON.stringify(markedIds(after)) !== JSON.stringify(remaining.sort())) violations.push(`marked ids ${chapter.content}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('an insertion of one of 585 chapters of up to three lines adds one section where the plan says, unless the chapter ends inside an open fence or comment', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of SMALL_DOCS) {
      for (const section of chapter.sections) {
        const plans: Array<{ options: Parameters<typeof insertSection>[1]; level: number; parentId: string | null; index: number; line: number }> = [
          {
            options: { after: section },
            level: section.level,
            parentId: section.parentId,
            index: chapter.sections.indexOf(section) + subtreeOf(chapter, section).length,
            line: section.subtreeEndLine,
          },
          {
            options: { after: null, before: section },
            level: section.level,
            parentId: section.parentId,
            index: chapter.sections.indexOf(section),
            line: section.headingLine,
          },
          { options: { after: null }, level: 1, parentId: null, index: chapter.sections.length, line: chapter.lines.length },
        ];
        if (section.level < 6) {
          plans.push({
            options: { after: section, asChild: true },
            level: section.level + 1,
            parentId: section.id,
            index: chapter.sections.indexOf(section) + subtreeOf(chapter, section).length,
            line: section.subtreeEndLine,
          });
        }
        for (const plan of plans) {
          const result = insertSection(chapter, plan.options);
          const after = parseContent(result.content);
          const swallowed = plan.line === chapter.lines.length && chapterEndsOpen(chapter.content);
          if (after.sections.length !== chapter.sections.length + (swallowed ? 0 : 1)) {
            violations.push(`count ${chapter.content}`);
            continue;
          }
          if (swallowed) {
            const identity = (list: readonly Section[]) => list.map((now) => [now.title, now.level, now.id]);
            if (JSON.stringify(identity(after.sections)) !== JSON.stringify(identity(chapter.sections))) {
              violations.push(`swallowed ${chapter.content}`);
            }
            continue;
          }
          const inserted = after.sections[plan.index];
          if (!inserted || inserted.title !== NEW_SECTION_TITLE || inserted.level !== plan.level || inserted.parentId !== plan.parentId) {
            violations.push(`place ${chapter.content}`);
            continue;
          }
          if (inserted.headingLine !== result.headingLine) violations.push(`heading line ${chapter.content}`);
          const others = after.sections.filter((_, position) => position !== plan.index);
          if (JSON.stringify(vocabulary(after, others)) !== JSON.stringify(vocabulary(chapter, chapter.sections))) {
            violations.push(`others ${chapter.content}`);
          }
        }
        if (section.level === 6) {
          let threw = false;
          try {
            insertSection(chapter, { after: section, asChild: true });
          } catch (error) {
            threw = error instanceof HeadingDepthError;
          }
          if (!threw) violations.push(`depth ${chapter.content}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('a move swaps exactly the two adjacent sibling blocks, and loses sections only when the later block ends the chapter open', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    let damaged = 0;
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        for (const direction of ['up', 'down'] as const) {
          const siblings = chapter.sections.filter((other) => other.parentId === section.parentId);
          const index = siblings.indexOf(section);
          const other = siblings[direction === 'up' ? index - 1 : index + 1];
          const out = moveSection(chapter, section, direction);
          if (!other) {
            if (out !== null) violations.push(`end ${chapter.content}`);
            continue;
          }
          if (out === null) {
            violations.push(`missing ${chapter.content}`);
            continue;
          }
          const later = direction === 'up' ? section : other;
          const predicted = later.subtreeEndLine === chapter.lines.length && chapterEndsOpen(chapter.content);
          if (keepsItsSections(chapter, out) === predicted) violations.push(`keeps ${chapter.content}`);
          if (predicted) {
            damaged += 1;
            continue;
          }
          const [first, second] = direction === 'up' ? [other, section] : [section, other];
          const firstRange = [chapter.sections.indexOf(first), chapter.sections.indexOf(first) + subtreeOf(chapter, first).length];
          const secondRange = [chapter.sections.indexOf(second), chapter.sections.indexOf(second) + subtreeOf(chapter, second).length];
          const expected = [
            ...chapter.sections.slice(0, firstRange[0]),
            ...chapter.sections.slice(secondRange[0], secondRange[1]),
            ...chapter.sections.slice(firstRange[0], firstRange[1]),
            ...chapter.sections.slice(secondRange[1]),
          ];
          const after = parseContent(out);
          if (JSON.stringify(vocabulary(after, after.sections)) !== JSON.stringify(vocabulary(chapter, expected))) {
            violations.push(`order ${chapter.content}`);
          }
          if (JSON.stringify(markedIds(after)) !== JSON.stringify(markedIds(chapter))) violations.push(`marked ${chapter.content}`);
        }
      }
    }
    expect(damaged).toBe(498);
    expect(violations).toEqual([]);
  });

  it('a level change either refuses because a heading would leave levels 1 to 6, or shifts exactly its subtree by one and touches nothing else', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        for (const delta of [1, -1] as const) {
          const subtree = subtreeOf(chapter, section);
          const refused = subtree.some((other) => other.level + delta < 1 || other.level + delta > 6);
          const out = shiftSectionLevel(chapter, section, delta);
          if (refused) {
            if (out !== null) violations.push(`should refuse ${chapter.content}`);
            continue;
          }
          if (out === null) {
            violations.push(`should shift ${chapter.content}`);
            continue;
          }
          const lines = out.split('\n');
          const after = parseContent(out);
          if (after.sections.length !== chapter.sections.length) {
            violations.push(`count ${chapter.content}`);
            continue;
          }
          const inSubtree = new Set(subtree.map((other) => other.headingLine));
          after.sections.forEach((now, position) => {
            const before = chapter.sections[position];
            if (now.title !== before.title || now.id !== before.id) violations.push(`identity ${chapter.content}`);
            if (now.level !== before.level + (inSubtree.has(before.headingLine) ? delta : 0)) violations.push(`level ${chapter.content}`);
            const source = sectionSource(chapter, before).split('\n');
            const shifted = sectionSource(after, now).split('\n');
            if (inSubtree.has(before.headingLine)) {
              if (shifted[0] !== `${'#'.repeat(now.level)}${source[0].replace(/^( {0,3})#{1,6}/, '')}`) violations.push(`heading ${chapter.content}`);
              if (JSON.stringify(shifted.slice(1)) !== JSON.stringify(source.slice(1))) violations.push(`body ${chapter.content}`);
            } else if (JSON.stringify(shifted) !== JSON.stringify(source)) {
              violations.push(`outside ${chapter.content}`);
            }
            if (JSON.stringify(now.marker) !== JSON.stringify(before.marker)) violations.push(`marker ${chapter.content}`);
            if (!inSubtree.has(before.headingLine) && lines[before.headingLine] !== chapter.lines[before.headingLine]) {
              violations.push(`untouched line ${chapter.content}`);
            }
          });
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('setting any of the six statuses on one of 585 short chapters writes only the marker line and keeps the section’s id, title, level and body', { timeout: TIMEOUT }, () => {
    const statuses: Array<SectionStatus | null> = [null, 'draft', 'ready', 'in-progress', 'done', 'blocked'];
    const violations: string[] = [];
    for (const chapter of SMALL_DOCS) {
      for (const section of chapter.sections) {
        for (const status of statuses) {
          const out = setSectionStatus(chapter, section, status);
          const starts = offsets(chapter.content);
          const lineStart = starts[section.headingLine];
          const lineEnd = lineStart + chapter.lines[section.headingLine].length;
          if (out.slice(0, lineStart) !== chapter.content.slice(0, lineStart)) violations.push(`prefix ${chapter.content}`);
          if (!out.endsWith(chapter.content.slice(lineEnd))) violations.push(`suffix ${chapter.content}`);
          const after = parseContent(out);
          const now = after.sections.find((other) => other.headingLine === section.headingLine);
          if (!now || now.id !== section.id || now.title !== section.title || now.level !== section.level || now.status !== status) {
            violations.push(`section ${chapter.content}`);
          }
          const others = after.sections.filter((other) => other.headingLine !== section.headingLine);
          const before = chapter.sections.filter((other) => other.headingLine !== section.headingLine);
          if (JSON.stringify(vocabulary(after, others)) !== JSON.stringify(vocabulary(chapter, before))) violations.push(`others ${chapter.content}`);
        }
        const ensured = ensureSectionMarker(chapter, section);
        const after = parseContent(ensured);
        const now = after.sections.find((other) => other.headingLine === section.headingLine);
        if (!now || now.id !== section.id || !now.hasMarker) violations.push(`marker ${chapter.content}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('an ordinary edit, one that adds a heading, and one that names a placeholder report no damage', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        const source = sectionSource(chapter, section);
        for (const next of [`${source}\n\nMore text.`, `${source}\n\n#### Extra subsection`, source]) {
          if (structuralDamage(chapter, parseContent(replaceSectionSource(chapter, section, next)), section.id).length > 0) {
            violations.push(`ordinary ${chapter.content}`);
          }
        }
      }
    }
    const placeholderLines = ['# New section', '## New section', '# A', '### New section', '', 'text'];
    for (const content of chapterContents(placeholderLines, 3)) {
      const chapter = parseContent(content);
      chapter.sections.forEach((section, index) => {
        if (section.title !== NEW_SECTION_TITLE || section.hasMarker) return;
        const out = replaceSectionSource(chapter, section, `${'#'.repeat(section.level)} Named ${index}`);
        if (structuralDamage(chapter, parseContent(out), section.id).length > 0) violations.push(`placeholder ${content}`);
        const after = parseContent(out);
        if (new Set(after.sections.map((now) => now.id)).size !== after.sections.length) violations.push(`unique ids ${content}`);
      });
    }
    expect(violations).toEqual([]);
  });

  it('an unclosed fence or comment that nothing later closes reports every section after the edited one', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    let fenceCases = 0;
    let commentCases = 0;
    for (const chapter of DOCS) {
      chapter.sections.forEach((section, index) => {
        const following = chapter.sections.slice(index + 1).map((other) => other.title);
        const rest = chapter.lines.slice(section.ownEndLine);
        if (!rest.some((line) => /^ {0,3}`{3,}/.test(line))) {
          const next = `${sectionSource(chapter, section)}\n\n\`\`\`\nnever closed`;
          const damage = structuralDamage(chapter, parseContent(replaceSectionSource(chapter, section, next)), section.id);
          if (JSON.stringify(damage) !== JSON.stringify(following)) violations.push(`fence ${chapter.content}`);
          fenceCases += 1;
        }
        if (!rest.some((line) => line.includes('-->'))) {
          const next = `${sectionSource(chapter, section)}\n\n<!-- todo`;
          const damage = structuralDamage(chapter, parseContent(replaceSectionSource(chapter, section, next)), section.id);
          if (JSON.stringify(damage) !== JSON.stringify(following)) violations.push(`comment ${chapter.content}`);
          commentCases += 1;
        }
      });
    }
    expect(fenceCases).toBeGreaterThan(0);
    expect(commentCases).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('an edit to a file with mixed line endings still changes only the edited section’s bytes', () => {
    const mixed = '# A\r\n\r\nbody one\n\n## B\r\n\r\nbody two\n';
    const chapter = parseContent(mixed);
    const section = chapter.sections[0];
    const out = replaceSectionSource(chapter, section, `${sectionSource(chapter, section)}\n\nappended`);
    const suffix = mixed.slice(mixed.indexOf('\n\n## B'));
    expect(out.startsWith(mixed.slice(0, mixed.indexOf('body one')))).toBe(true);
    expect(out.endsWith(suffix)).toBe(true);
    expect(out.slice(0, out.length - suffix.length)).toContain('appended');
    expect(out.endsWith('## B\r\n\r\nbody two\n')).toBe(true);
  });

  it('every edit keeps a CRLF chapter CRLF and keeps a byte-order mark at the front', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      if (!chapter.content.includes('\n')) continue;
      const windows = parseContent(crlf(chapter.content));
      for (const section of windows.sections) {
        const next = `${sectionSource(windows, section)}\n\nmore`;
        const results = [
          replaceSectionSource(windows, section, next),
          deleteSection(windows, section),
          setSectionStatus(windows, section, 'done'),
          shiftSectionLevel(windows, section, 1) ?? windows.content,
          moveSection(windows, section, 'up') ?? windows.content,
          insertSection(windows, { after: section }).content,
        ];
        for (const out of results) {
          if (out.split('\n').slice(0, -1).some((line) => !line.endsWith('\r'))) violations.push(`crlf ${windows.content}`);
        }
      }
      const bom = parseContent(`﻿${chapter.content}`);
      for (const section of bom.sections) {
        for (const out of [deleteSection(bom, section), setSectionStatus(bom, section, 'ready'), ensureSectionMarker(bom, section)]) {
          if (out.charCodeAt(0) !== 0xfeff) violations.push(`bom ${chapter.content}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('edit properties over generated chapters', () => {
  it('every body edit of a generated chapter leaves the sections it did not name byte for byte as they were', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000 }), (plans, seed) => {
        const chapter = parseChapter(specFromPlans(plans)[0]);
        if (chapter.sections.length === 0) return;
        const section = chapter.sections[seed % chapter.sections.length];
        const index = chapter.sections.indexOf(section);
        const out = replaceSectionSource(chapter, section, `${sectionSource(chapter, section)}\n\nmore`);
        const after = parseChapter({ path: chapter.path, content: out });
        expect(after.sections.length).toBe(chapter.sections.length);
        after.sections.forEach((now, position) => {
          if (position === index) return;
          expect([now.id, now.title, now.level]).toEqual([chapter.sections[position].id, chapter.sections[position].title, chapter.sections[position].level]);
          expect(sectionSource(after, now)).toBe(sectionSource(chapter, chapter.sections[position]));
        });
      }),
      { numRuns: EDIT_RUNS }
    );
  });
});
