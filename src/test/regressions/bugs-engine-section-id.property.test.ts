import fc from 'fast-check';
import { describe, expect, it } from 'bun:test';
import { HeadingDepthError, insertSection, parseChapter, replaceSectionSource, slugify, structuralDamage } from '../../core';
import type { Chapter, Section } from '../../core/types';

const parse = (content: string): Chapter => parseChapter({ path: 'doc.md', content });
const find = (chapter: Chapter, id: string): Section => {
  const section = chapter.sections.find((candidate) => candidate.id === id);
  if (!section) throw new Error(`no section ${id}`);
  return section;
};

const title = fc.stringMatching(/^\p{L}[\p{L}\p{N} _-]{0,23}$/u);

describe('four faults between a new card and its first run (9ad3b30)', () => {
  it('takes its id from the first real title, and keeps it however often the same title is saved', () => {
    fc.assert(
      fc.property(title, (first) => {
        fc.pre(slugify(first) !== 'new-section');
        const chapter = parse('# New section');
        const saved = parse(replaceSectionSource(chapter, chapter.sections[0], `# ${first}`));
        expect(saved.sections[0].id).toBe(slugify(first));
        expect(saved.sections[0].hasMarker).toBe(false);
        const again = parse(replaceSectionSource(saved, saved.sections[0], `# ${first}`));
        expect(again.sections[0].id).toBe(slugify(first));
        expect(again.sections[0].hasMarker).toBe(false);
      }),
      { numRuns: 25 }
    );
  });

  it('writes a marker only when another section already has the id its title gives, and takes the next free id', () => {
    fc.assert(
      fc.property(title, fc.boolean(), (first, collide) => {
        const slug = slugify(first);
        fc.pre(slug !== 'new-section');
        const second = collide ? `${first}!` : `${first} two`;
        fc.pre(collide ? slugify(second) === slug : slugify(second) !== slug);
        const chapter = parse(`# New section\n\n# ${second}`);
        const saved = parse(replaceSectionSource(chapter, chapter.sections[0], `# ${first}`));
        const ids = saved.sections.map((section) => section.id);
        expect(new Set(ids).size).toBe(ids.length);
        if (collide) {
          expect(saved.sections[0].id).toBe(`${slug}-2`);
          expect(saved.sections[0].hasMarker).toBe(true);
        } else {
          expect(saved.sections[0].id).toBe(slug);
          expect(saved.sections[0].hasMarker).toBe(false);
        }
      }),
      { numRuns: 20 }
    );
  });

  it('pins the id of a titled section when it is renamed again', () => {
    fc.assert(
      fc.property(title, title, (first, second) => {
        fc.pre(slugify(first) !== 'new-section');
        fc.pre(first !== second);
        const chapter = parse(`# ${first}\n\nBody.`);
        const saved = parse(replaceSectionSource(chapter, chapter.sections[0], `# ${second}\n\nBody.`));
        expect(saved.sections[0].id).toBe(slugify(first));
        expect(saved.sections[0].hasMarker).toBe(true);
      }),
      { numRuns: 15 }
    );
  });

  it('does not mistake a following placeholder taking the next id for a swallowed section', () => {
    const chapter = parse('# New section\n\n# New section\n\n# Kept');
    const saved = parse(replaceSectionSource(chapter, chapter.sections[0], '# Saving a link'));
    expect(saved.sections.map((section) => section.id)).toEqual(['saving-a-link', 'new-section', 'kept']);
    expect(structuralDamage(chapter, saved, chapter.sections[0].id)).toEqual([]);
  });
});

describe('four faults between a new card and its first run (9ad3b30)', () => {
  it('refuses a child under any sixth-level heading, rather than writing a sibling', () => {
    fc.assert(
      fc.property(title, (heading) => {
        const chapter = parse(`###### ${heading}\n\nBody.`);
        const deep = find(chapter, chapter.sections[0].id);
        expect(deep.level).toBe(6);
        expect(() => insertSection(chapter, { after: deep, asChild: true, title: 'Deeper' })).toThrow(HeadingDepthError);
        expect(() => insertSection(chapter, { after: deep, asChild: true, title: 'Deeper' })).toThrow(/six heading levels/i);
      }),
      { numRuns: 10 }
    );
  });
});
