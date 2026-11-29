import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { parseChapter, parseHeadingLine } from '../../core';
import { draftSource, firstChapterSource, openSection, titleText } from '../../lib/sectionDraft';

const DRAFT_RUNS = 200;

const word = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const title = fc.array(word, { minLength: 1, maxLength: 3 }).map((words) => words.join(' '));
const body = fc.array(fc.array(word, { minLength: 1, maxLength: 3 }).map((words) => words.join(' ')), { minLength: 1, maxLength: 4 }).map((lines) => lines.join('\n'));


const TIMEOUT = 30_000;

describe('section draft invariants', () => {
  it('a section source written back from its own draft is the same source, for every level, gap and body', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), title, fc.integer({ min: 0, max: 2 }), body, (level, heading, gap, text) => {
        const source = `${'#'.repeat(level)} ${heading}\n${'\n'.repeat(gap)}${text}`;
        const opened = openSection(source);
        expect(opened.level).toBe(level);
        expect(opened.gap).toBe(gap);
        expect(opened.draft).toEqual({ title: heading, body: text });
        expect(draftSource(opened, opened.draft)).toBe(source);
      }),
      { numRuns: DRAFT_RUNS }
    );
  });

  it('writing a draft keeps the level, never writes a marker and never leaves the author’s text in the title', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), fc.string({ maxLength: 40 }), (level, heading) => {
        const opened = openSection(`${'#'.repeat(level)} Start\n\nBody`);
        expect(opened.level).toBe(level);
        const out = draftSource(opened, { title: heading, body: 'Plain body.' });
        const firstLine = out.split(/\r?\n/)[0];
        const parsed = parseHeadingLine(firstLine);
        expect(parsed).not.toBeNull();
        expect(parsed!.level).toBe(level);
        expect(parsed!.marker).toBeNull();
        expect(out).not.toContain('<!--');
        const chapter = parseChapter({ path: 'a.md', content: out });
        expect(chapter.sections.length).toBe(1);
        expect(chapter.sections[0].body).toBe('Plain body.');
      }),
      { numRuns: DRAFT_RUNS }
    );
  });

  it('a title never carries an HTML comment, a run of whitespace or a broken line, and cleaning it twice changes nothing', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (raw) => {
        const cleaned = titleText(raw);
        expect(cleaned).not.toContain('<!--');
        expect(cleaned).not.toMatch(/\s{2,}/);
        expect(cleaned).toBe(cleaned.trim());
        expect(cleaned).not.toContain('\n');
        expect(titleText(cleaned)).toBe(cleaned);
      }),
      { numRuns: DRAFT_RUNS }
    );
    expect(titleText('Runs <!-- section:id="hijacked" --> and branches')).toBe('Runs and branches');
    expect(titleText('Runs <!-- never closed')).toBe('Runs');
    expect(titleText('')).toBe('');
  });

  it('a chapter’s first source has the title as its level-one heading, its body under a blank line, and ends with one newline', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(title, body, (heading, text) => {
        const source = firstChapterSource({ title: heading, body: text });
        expect(source.endsWith('\n')).toBe(true);
        expect(source.endsWith('\n\n')).toBe(false);
        const chapter = parseChapter({ path: 'a.md', content: source });
        expect(chapter.sections.length).toBe(1);
        expect(chapter.sections[0].level).toBe(1);
        expect(chapter.sections[0].title).toBe(titleText(heading) || 'Untitled');
        expect(chapter.sections[0].body).toBe(text);
        expect(source).toBe(`# ${heading}\n\n${text}\n`);
        expect(source).not.toContain('<!--');
      }),
      { numRuns: DRAFT_RUNS }
    );
    expect(firstChapterSource({ title: 'Bookmark shelf', body: '' })).toBe('# Bookmark shelf\n');
  });

  it('opening a draft and writing it again is stable, so saving twice writes the same bytes', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), title, fc.integer({ min: 0, max: 2 }), body, (level, heading, gap, text) => {
        const first = `${'#'.repeat(level)} ${heading}\n${'\n'.repeat(gap)}${text}`;
        const opened = openSection(first);
        const written = draftSource(opened, { title: opened.draft.title.toUpperCase(), body: `${opened.draft.body}\nMore.` });
        const reopened = openSection(written);
        expect(draftSource(reopened, reopened.draft)).toBe(written);
        expect(reopened.level).toBe(level);
      }),
      { numRuns: DRAFT_RUNS }
    );
  });
});
