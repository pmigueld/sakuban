import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  Chapter,
  SECTION_STATUSES,
  Section,
  formatHeadingLine,
  formatMarker,
  parseChapter,
  parseHeadingLine,
  parseMarker,
  slugify,
  uniqueId,
} from '../../core';
import { PARSE_FORM_LINES, PARSE_LINES, chapterContents, crlf, parseContent, parseFormLinesArbitrary } from './coreArbitraries';

const ALPHABET = PARSE_LINES;
const MAX_LINES = 4;
const CONTENTS = chapterContents(ALPHABET, MAX_LINES);
const DOCS = CONTENTS.map((content) => parseContent(content));

const FORM_ALPHABET = PARSE_FORM_LINES;
const MAX_FORM_LINES = 2;
const FORM_CONTENTS = chapterContents(FORM_ALPHABET, MAX_FORM_LINES);
const FORM_STRINGS = [...new Set([...FORM_CONTENTS, ...FORM_CONTENTS.map(crlf)])];
const FORM_DOCS = FORM_STRINGS.map((content) => parseContent(content));
const ALL_STRINGS = [...CONTENTS, ...FORM_STRINGS];
const ALL_DOCS = [...DOCS, ...FORM_DOCS];

const PARSE_RUNS = 300;

function nearestSmaller(sections: readonly Section[], index: number): Section | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (sections[i].level < sections[index].level) return sections[i];
  }
  return null;
}

function expectedSubtreeEnd(chapter: Chapter, index: number): number {
  for (let i = index + 1; i < chapter.sections.length; i += 1) {
    if (chapter.sections[i].level <= chapter.sections[index].level) return chapter.sections[i].headingLine;
  }
  return chapter.lines.length;
}

function trimmedBody(chapter: Chapter, section: Section): string {
  let start = section.headingLine + 1;
  let end = section.ownEndLine;
  while (start < end && chapter.lines[start].trim() === '') start += 1;
  while (end > start && chapter.lines[end - 1].trim() === '') end -= 1;
  return chapter.lines.slice(start, end).join('\n');
}

function childrenOf(sections: readonly Section[], parent: Section): Section[] {
  return sections.filter((section) => section.parentId === parent.id);
}

function checkIds(chapter: Chapter): void {
  const ids = chapter.sections.map((section) => section.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const section of chapter.sections) {
    expect(section.id.length).toBeGreaterThan(0);
    expect(section.level).toBeGreaterThanOrEqual(1);
    expect(section.level).toBeLessThanOrEqual(6);
    expect(section.title).not.toContain('\n');
    expect(section.status === null || SECTION_STATUSES.includes(section.status)).toBe(true);
    const heading = parseHeadingLine(chapter.lines[section.headingLine]);
    expect(heading).not.toBeNull();
    expect(heading!.level).toBe(section.level);
    expect(heading!.title || 'Untitled').toBe(section.title);
    expect(heading!.marker?.status ?? null).toBe(section.status);
    expect(Boolean(heading!.marker?.id)).toBe(section.hasMarker);
    expect(heading!.marker?.extra.some(([name, value]) => name === 'context' && value === 'always') ?? false).toBe(section.pinned);
  }
}

function checkDerivedIds(chapter: Chapter): void {
  const markerIds = chapter.sections.filter((section) => section.hasMarker).map((section) => section.marker!.id);
  for (const section of chapter.sections) {
    if (section.hasMarker) {
      const claimed = section.marker!.id;
      expect(section.id === claimed || section.id.startsWith(`${claimed}-`)).toBe(true);
    } else {
      const heading = parseHeadingLine(chapter.lines[section.headingLine]);
      const slug = slugify(heading ? heading.title : section.title);
      expect(section.id === slug || new RegExp(`^${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[2-9]\\d*$`).test(section.id)).toBe(true);
      expect(markerIds.includes(section.id)).toBe(false);
    }
  }
}

function checkTiling(chapter: Chapter): void {
  const top = chapter.sections.filter((section) => section.parentId === null);
  for (let i = 0; i < top.length; i += 1) {
    expect(top[i].subtreeEndLine).toBe(i + 1 < top.length ? top[i + 1].headingLine : chapter.lines.length);
    expect(top[i].ownEndLine).toBeGreaterThan(top[i].headingLine);
  }
  const firstHeading = chapter.sections[0]?.headingLine ?? chapter.lines.length;
  const raw = top.map((section) => chapter.lines.slice(section.headingLine, section.subtreeEndLine).join('\n')).join('\n');
  expect(raw).toBe(chapter.lines.slice(firstHeading).join('\n'));
}

function checkRanges(chapter: Chapter): void {
  chapter.sections.forEach((section, index) => {
    expect(section.subtreeEndLine).toBe(expectedSubtreeEnd(chapter, index));
    expect(section.ownEndLine).toBe(index + 1 < chapter.sections.length ? chapter.sections[index + 1].headingLine : chapter.lines.length);
  });
}

function checkParents(chapter: Chapter): void {
  chapter.sections.forEach((section, index) => {
    const parent = nearestSmaller(chapter.sections, index);
    expect(section.parentId).toBe(parent?.id ?? null);
    expect(section.depth).toBe(parent ? parent.depth + 1 : 0);
    if (parent) {
      expect(section.level).toBeGreaterThan(parent.level);
      expect(section.headingLine).toBeGreaterThan(parent.headingLine);
      expect(section.subtreeEndLine).toBeLessThanOrEqual(parent.subtreeEndLine);
    }
    const children = childrenOf(chapter.sections, section);
    expect(section.childIds).toEqual(children.map((child) => child.id));
    children.forEach((child, childIndex) => {
      expect(child.headingLine).toBeGreaterThan(section.headingLine);
      const end = childIndex + 1 < children.length ? children[childIndex + 1].headingLine : section.subtreeEndLine;
      expect(child.subtreeEndLine).toBe(end);
    });
    if (children.length > 0) expect(section.subtreeEndLine).toBe(children[children.length - 1].subtreeEndLine);
    else expect(section.subtreeEndLine).toBe(section.ownEndLine);
  });
}

function checkBodies(chapter: Chapter): void {
  for (const section of chapter.sections) {
    expect(section.body).toBe(trimmedBody(chapter, section));
    if (section.body !== '') {
      const lines = section.body.split('\n');
      expect(lines[0].trim()).not.toBe('');
      expect(lines[lines.length - 1].trim()).not.toBe('');
      const from = chapter.lines.indexOf(lines[0], section.headingLine + 1);
      expect(from).toBeGreaterThan(section.headingLine);
      for (let i = 1; i < lines.length; i += 1) expect(chapter.lines[from + i]).toBe(lines[i]);
    }
  }
}

function checkMarkers(chapter: Chapter): void {
  for (const section of chapter.sections) {
    if (!section.hasMarker) continue;
    const marker = section.marker!;
    const roundTrip = parseMarker(formatMarker(marker));
    expect(roundTrip?.marker).toEqual(marker);
    const heading = parseHeadingLine(formatHeadingLine(section.level, section.title, marker));
    expect(heading).toEqual({ level: section.level, title: section.title, marker });
  }
}

function checkEveryInvariant(chapter: Chapter): void {
  checkIds(chapter);
  checkDerivedIds(chapter);
  checkTiling(chapter);
  checkRanges(chapter);
  checkParents(chapter);
  checkBodies(chapter);
  checkMarkers(chapter);
}


const TIMEOUT = 30_000;

describe('parse invariants', () => {
  it(`enumerates every chapter of up to ${MAX_LINES} lines from the ${ALPHABET.length}-line alphabet, ${CONTENTS.length} in all`, { timeout: TIMEOUT }, () => {
    const expected = Array.from({ length: MAX_LINES + 1 }, (_, power) => ALPHABET.length ** power).reduce((sum, count) => sum + count, 0);
    expect(CONTENTS.length).toBe(expected);
    expect(new Set(CONTENTS).size).toBe(expected - 1);
  });

  it(`enumerates every chapter of up to ${MAX_FORM_LINES} lines from the ${FORM_ALPHABET.length}-line forms alphabet, ${FORM_CONTENTS.length} in all and ${FORM_STRINGS.length} with CRLF`, { timeout: TIMEOUT }, () => {
    const expected = Array.from({ length: MAX_FORM_LINES + 1 }, (_, power) => FORM_ALPHABET.length ** power).reduce((sum, count) => sum + count, 0);
    expect(FORM_CONTENTS.length).toBe(expected);
    expect(FORM_STRINGS.length).toBe(expected + (expected - FORM_ALPHABET.length - 1));
    expect(ALL_DOCS.length).toBe(DOCS.length + FORM_STRINGS.length);
  });

  it('parsing a chapter keeps its content byte for byte', { timeout: TIMEOUT }, () => {
    ALL_DOCS.forEach((chapter, index) => expect(chapter.content).toBe(ALL_STRINGS[index]));
    for (const content of ['﻿# A\r\n\r\nbody', '# A\n\n## B\n', '', '\r\n\r\n']) {
      expect(parseContent(content).content).toBe(content);
    }
  });

  it('every section id is unique within its chapter, and an id agrees with the heading it came from', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkIds(chapter);
  });

  it('a derived id is its title slug, a marker id keeps its name, and a derived id never takes an explicit one', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkDerivedIds(chapter);
  });

  it('the top-level sections tile the text after the first heading, line range to line range', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkTiling(chapter);
  });

  it('every section stops at the next heading of its own level or above', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkRanges(chapter);
  });

  it("a section's parent is the nearest earlier heading with a smaller level, and its children tile its subtree", { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkParents(chapter);
  });

  it('a body is the section’s own lines with blank edges trimmed', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkBodies(chapter);
  });

  it('a marker survives formatting and parsing with the same prefix, id, status and unknown attributes', { timeout: TIMEOUT }, () => {
    for (const chapter of ALL_DOCS) checkMarkers(chapter);
  });

  it('every combination of the forms lines keeps the same invariants, with either line ending', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(parseFormLinesArbitrary, (lines) => {
        const content = lines.join('\n');
        checkEveryInvariant(parseContent(content));
        checkEveryInvariant(parseContent(crlf(content)));
      }),
      { numRuns: PARSE_RUNS }
    );
  });

  it('chapter keys drop the extension, titles fall back through frontmatter, first heading and file name, and pinning follows the frontmatter', { timeout: TIMEOUT }, () => {
    const samples: Array<[string, string]> = [
      ['03-execution.md', '# Execution\n\nbody'],
      ['10-api.md', 'Just prose.'],
      ['backend/01-run_engine.md', 'Just prose.'],
      ['02-execution.MD', '---\ntitle: "The Engine"\n---\n# Other'],
      ['04-notes.md', '---\ncontext: always\n---\n# Notes'],
      ['05-x.md', '---\ncontext: " ALWAYS "\n---\n# X'],
    ];
    for (const [path, content] of samples) {
      const chapter = parseChapter({ path, content });
      expect(chapter.key).toBe(path.replace(/\.md$/i, ''));
      expect(chapter.title.length).toBeGreaterThan(0);
      expect(chapter.pinned).toBe(chapter.frontmatter.context?.trim().toLowerCase() === 'always');
    }
    expect(parseChapter({ path: '03-execution.md', content: samples[0][1] }).title).toBe('Execution');
    expect(parseChapter({ path: '10-api.md', content: samples[1][1] }).title).toBe('Api');
    expect(parseChapter({ path: 'backend/01-run_engine.md', content: samples[2][1] }).title).toBe('Run engine');
    expect(parseChapter({ path: '02-execution.MD', content: samples[3][1] }).title).toBe('The Engine');
    expect(parseChapter({ path: '04-notes.md', content: samples[4][1] }).pinned).toBe(true);
    expect(parseChapter({ path: '05-x.md', content: samples[5][1] }).pinned).toBe(true);
  });

  it('a heading or link inside a fence or a comment of several lines is not prose, and an unclosed one runs to the end', { timeout: TIMEOUT }, () => {
    const closed = ['# Kept', '```md', '# Hidden', '[[#hidden-link]]', '```', '## After', 'See [[#kept]]'].join('\n');
    const chapter = parseContent(closed);
    expect(chapter.sections.map((section) => section.title)).toEqual(['Kept', 'After']);
    expect(chapter.lines[6]).toBe('See [[#kept]]');
    expect(chapter.sections[1].links.map((link) => link.sectionId)).toEqual(['kept']);
    expect(chapter.sections.flatMap((section) => section.links).map((link) => link.sectionId)).not.toContain('hidden-link');
    expect(parseContent('# A\n\n<!--\n## Hidden\n[[#x]]\n-->\n\n## B').sections.map((section) => section.title)).toEqual(['A', 'B']);
    const open = ['# A', '```', '## B', '[[#c]]', '# D'].join('\n');
    const swallowed = parseContent(open);
    expect(swallowed.sections.map((section) => section.title)).toEqual(['A']);
    expect(swallowed.sections[0].links).toEqual([]);
    expect(parseContent('# A\n\n<!--\n## B\n[[#c]]').sections.map((section) => section.title)).toEqual(['A']);
  });
});

describe('id helpers', () => {
  it('uniqueId never returns an id that was taken and always adds its answer to the set', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[a-z][a-z0-9-]{0,6}$/), { maxLength: 6 }), fc.stringMatching(/^[a-z][a-z0-9-]{0,4}$/), (taken, base) => {
        const takenSet = new Set(taken);
        const id = uniqueId(base, takenSet);
        expect(taken.includes(id)).toBe(false);
        expect(takenSet.has(id)).toBe(true);
      }),
      { numRuns: PARSE_RUNS }
    );
  });

  it('slugify always gives a non-empty id with no whitespace and no hyphen at either end, and slugging it again changes nothing', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (title) => {
        const slug = slugify(title);
        expect(slug.length).toBeGreaterThan(0);
        expect(/\s/.test(slug)).toBe(false);
        expect(slug.startsWith('-')).toBe(false);
        expect(slug.endsWith('-')).toBe(false);
        expect(slugify(slug)).toBe(slug);
      }),
      { numRuns: PARSE_RUNS }
    );
    expect(slugify('')).toBe('section');
    expect(slugify('!!!')).toBe('section');
  });

  it('a marker written by formatting states the same thing it was parsed from', { timeout: TIMEOUT }, () => {
    const statuses = [null, ...SECTION_STATUSES] as const;
    const marker = fc.record({
      prefix: fc.constantFrom('section', 'card'),
      id: fc.stringMatching(/^[a-z](?:[a-z0-9 _-]{0,7}[a-z0-9_-])?$/),
      status: fc.constantFrom(...statuses),
      extra: fc.array(fc.tuple(fc.constantFrom('role', 'owner', 'context'), fc.stringMatching(/^[a-z0-9 ._-]{0,8}$/)), { maxLength: 2 }),
    });
    fc.assert(
      fc.property(marker, (candidate) => {
        const found = parseMarker(formatMarker(candidate));
        expect(found?.marker).toEqual(candidate);
      }),
      { numRuns: PARSE_RUNS }
    );
  });
});
