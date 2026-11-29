import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'bun:test';

import { hashText, type Section, type SpecFileData } from '../../core';
import { Contents } from '../../features/contents/Contents';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

interface Shape {
  frontmatter: boolean;
  headings: Array<{ level: number; marker: boolean }>;
}

const arbitraryShape: fc.Arbitrary<Shape> = fc.record({
  frontmatter: fc.boolean(),
  headings: fc.array(fc.record({ level: fc.integer({ min: 1, max: 3 }), marker: fc.boolean() }), { minLength: 1, maxLength: 6 }),
});

function contentOf(shape: Shape): string {
  const lines: string[] = [];
  if (shape.frontmatter) lines.push('---', 'title: Chapter', '---', '');
  shape.headings.forEach((heading, index) => {
    const marker = heading.marker ? ` <!-- section:id="s${index}" status="ready" -->` : '';
    lines.push(`${'#'.repeat(heading.level)} Part ${index}${marker}`, '', `Body ${index}.`, '');
  });
  return lines.join('\n');
}

function titleSectionOf(sections: Section[], title: string): Section | null {
  const first = sections[0];
  return first && first.level === 1 && first.title === title ? first : null;
}

describe('close six findings from review of the rebuilt interface (a1e6c45)', () => {
  test('the contents list every section of a chapter except the heading that stands for it, and the chapter row selects that heading or the first one', async () => {
    await fc.assert(
      fc.asyncProperty(arbitraryShape, async (shape) => {
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([file('01-project.md', contentOf(shape))]);
        const chapter = getState().spec.chapterByKey.get('01-project')!;
        const title = titleSectionOf(chapter.sections, chapter.title);
        const shown = chapter.sections.filter((section) => section !== title).map((section) => section.ref);

        const user = userEvent.setup();
        const { container } = render(<Contents readOnly={false} />);
        try {
          const refs = new Set(chapter.sections.map((section) => section.ref));
          const listed = Array.from(container.querySelectorAll('[data-slot="tree-label"] span[title]'))
            .map((element) => element.getAttribute('title'))
            .filter((value): value is string => value !== null && refs.has(value));
          expect(new Set(listed), JSON.stringify(shape)).toEqual(new Set(shown));

          const chapterLabel = screen.getByText(chapter.title, { selector: 'span' }).closest('[data-slot="tree-label"]');
          expect(chapterLabel, 'the chapter has a row of its own').not.toBeNull();
          await user.click(chapterLabel!);
          expect(getState().selectedRef).toBe((title ?? chapter.sections[0]).ref);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 10 }
    );
  });
});
