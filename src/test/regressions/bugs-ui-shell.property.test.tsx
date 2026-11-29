import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { buildWorkspace, hashText, type SpecFileData } from '../../core';
import { Contents } from '../../features/contents/Contents';
import { searchSpec } from '../../features/shell/QuickSwitcher';
import { resetState, setFiles, setState } from '../../store/store';

vi.setConfig({ testTimeout: 30_000 });

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const WORDS = ['payment', 'terms', 'ledger', 'design', 'engine', 'margin', 'agent', 'token'] as const;

const OUTLINE = [file('01-a.md', ['# Alpha', 'One.', '## Beta', 'Two.', '## Gamma', 'Three.'].join('\n\n'))];

afterEach(cleanup);

describe('the window stays under its header, and Find puts an exact title first (1f56272)', () => {
  it('puts a title matching the words exactly before every title that only starts with them', () => {
    fc.assert(
      fc.property(fc.constantFrom(...WORDS), fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 1, maxLength: 14 }), (word, numbers) => {
        const files = numbers.map((number, index) => file(`manual-${String(index).padStart(2, '0')}.md`, `# ${word} manual ${number}`));
        files.push(file('terms.md', `# Handbook\n\n## ${word}`));
        const hits = searchSpec(buildWorkspace(files), word);
        const exact = hits.findIndex((hit) => hit.title.toLowerCase() === word);
        expect(exact).toBeGreaterThanOrEqual(0);
        hits.forEach((hit, index) => {
          const title = hit.title.toLowerCase();
          if (title !== word && title.startsWith(word)) expect(index).toBeGreaterThan(exact);
        });
      }),
      { numRuns: 25 }
    );
  });

  it('finds any section by its explicit id, wherever it sits in its chapter', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 999 }), (count, at, number) => {
        const id = `sec-${number}`;
        const headings = Array.from({ length: count + 1 }, (_, index) => `${'#'.repeat(Math.min(index + 1, 6))} Part ${index}`);
        headings[Math.min(at, count)] += ` <!-- section:id="${id}" -->`;
        const spec = buildWorkspace([file('01-one.md', headings.join('\n\n'))]);
        expect(searchSpec(spec, id, 100).map((hit) => hit.ref)).toContain(`01-one#${id}`);
      }),
      { numRuns: 30 }
    );
  });

  it('marks where the page is scrolled only while the Document page is showing', () => {
    fc.assert(
      fc.property(fc.constantFrom('document', 'ledger', 'compare'), fc.constantFrom('page', 'columns'), (view, layout) => {
        resetState({ phase: 'ready', view: view as 'document' | 'ledger' | 'compare', layout: layout as 'page' | 'columns' });
        setFiles(OUTLINE);
        setState({ selectedRef: '01-a#alpha', viewRef: '01-a#beta' });
        const { container } = render(<Contents readOnly />);
        const marked = container.querySelectorAll('[data-here="true"]').length;
        expect(marked).toBe(view === 'document' && layout === 'page' ? 1 : 0);
        cleanup();
      }),
      { numRuns: 6 }
    );
  });
});
