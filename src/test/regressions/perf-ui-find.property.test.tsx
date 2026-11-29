import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { useEffect, useMemo, useState } from 'react';
import { afterEach, describe, expect, it } from 'bun:test';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { SpecWorkspace, hashText, type SpecFileData } from '../../core';
import { QuickSwitcher, searchSpec } from '../../features/shell/QuickSwitcher';
import { select, setSwitcherOpen } from '../../store/actions';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';
import { CommandPalette } from '../../ui/CommandPalette';

function referencePlainLine(line: string): string {
  return line
    .replace(/<!--.*?-->/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/^[\s>|*+-]+|[\s|]+$/g, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

interface SwitcherHit {
  ref: string;
  title: string;
  context: string;
  chapter: string;
  kind: 'chapter' | 'section' | 'text';
}

function referenceSearchSpec(spec: SpecWorkspace, query: string, limit = 12): SwitcherHit[] {
  const q = query.trim().toLowerCase();
  const ranked: Array<[rank: number, hit: SwitcherHit]> = [];
  for (const chapter of spec.chapters) {
    const first = chapter.sections[0];
    const chapterTitle = chapter.title.toLowerCase();
    const chapterHit = first !== undefined && (!q || chapterTitle.includes(q) || chapter.key.toLowerCase().includes(q));
    if (chapterHit) {
      ranked.push([
        chapterTitle === q ? 0 : chapterTitle.startsWith(q) ? 1 : 3,
        { ref: first.ref, title: chapter.title, context: chapter.path, chapter: chapter.title, kind: 'chapter' },
      ]);
    }
    if (!q) continue;
    for (const section of chapter.sections) {
      const title = section.title.toLowerCase();
      if (title.includes(q) || section.id.includes(q)) {
        if (chapterHit && section === first && title === chapterTitle) continue;
        ranked.push([
          title === q ? 0 : title.startsWith(q) ? 2 : 4,
          { ref: section.ref, title: section.title, context: section.ref, chapter: chapter.title, kind: 'section' },
        ]);
        continue;
      }
      const at = section.body.toLowerCase().indexOf(q);
      if (at !== -1) {
        const lineStart = section.body.lastIndexOf('\n', at) + 1;
        const lineEnd = section.body.indexOf('\n', at);
        const line = referencePlainLine(section.body.slice(lineStart, lineEnd === -1 ? undefined : lineEnd));
        ranked.push([5, { ref: section.ref, title: section.title, context: line.length > 90 ? `${line.slice(0, 90)}…` : line, chapter: chapter.title, kind: 'text' }]);
      }
    }
  }
  return ranked
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(([, hit]) => hit);
}

function ReferenceQuickSwitcher() {
  const open = useApp((s) => s.switcherOpen);
  const spec = useApp((s) => s.spec);
  const [query, setQuery] = useState('');
  const hits = useMemo(() => (open ? referenceSearchSpec(spec, query) : []), [open, spec, query]);

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={setSwitcherOpen}
      label="Find a chapter or section"
      placeholder="Find a chapter, a section, or some text"
      query={query}
      onQueryChange={setQuery}
      items={hits}
      itemKey={(hit) => `${hit.kind}:${hit.ref}`}
      renderItem={(hit) => (
        <>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{hit.title}</span>
            <span className={`block truncate text-[11.5px] text-ink-3 ${hit.kind === 'text' ? '' : 'font-mono'}`}>{hit.context}</span>
          </span>
          <span className="ui-label shrink-0">{hit.kind === 'chapter' ? 'Chapter' : hit.chapter}</span>
        </>
      )}
      onSelect={(hit) => {
        setSwitcherOpen(false);
        select(hit.ref, { scroll: true });
      }}
      empty="Nothing in the specification matches."
    />
  );
}

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const WORDS = ['workspace', 'section', 'chapter', 'context', 'lineage', 'run', 'link', 'theme', 'column', 'worktree', 'margin', 'history'];
const QUERIES = ['w', 'wo', 'work', 'workspace', 'sec', 'run', 'ch', 'led', 'the', 'a', 'xyz'];

const arbFiles = (): fc.Arbitrary<SpecFileData[]> =>
  fc
    .record({
      chapters: fc.integer({ min: 1, max: 3 }),
      sections: fc.integer({ min: 1, max: 5 }),
      picks: fc.array(fc.integer({ min: 0, max: 200 }), { minLength: 1, maxLength: 4 }),
    })
    .map((raw) =>
      Array.from({ length: raw.chapters }, (_, chapter) => {
        const parts = [`# ${WORDS[chapter]} chapter`, '', 'Opening words about the workspace.'];
        for (let section = 0; section < raw.sections; section++) {
          const pick = raw.picks[section % raw.picks.length];
          const word = WORDS[pick % WORDS.length];
          parts.push('', `## ${word} part ${section} <!-- section:id="c${chapter}-s${section}" -->`, '', `A paragraph about the ${word}, with [[#c${chapter}-s0]] in it.`);
        }
        const content = `${parts.join('\n')}\n`;
        return file(`${String(chapter).padStart(2, '0')}-${WORDS[chapter % WORDS.length]}.md`, content);
      })
    );

function normalized(html: string): string {
  return html
    .replace(/ui-sdk-[A-Za-z0-9_-]+/g, 'ui-sdk-generated')
    .replace(/\s+/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
}

function dialogHtml(container: HTMLElement): string {
  const dialog = container.querySelector('[role="dialog"]');
  return dialog ? normalized(dialog.outerHTML) : '';
}

function type(into: HTMLElement, value: string): void {
  const input = into.querySelector<HTMLInputElement>('input');
  if (!input) throw new Error('the Find field is missing');
  fireEvent.change(input, { target: { value } });
}

afterEach(cleanup);

describe('Find says the same thing with an index as it did scanning the text every time (perf item 3)', () => {
  it('returns the same hits, in the same order, with the same snippets', () => {
    fc.assert(
      fc.property(arbFiles(), (files) => {
        resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false });
        setFiles(files);
        const spec = getState().spec;
        for (const query of QUERIES) {
          expect(searchSpec(spec, query)).toEqual(referenceSearchSpec(spec, query));
        }
      }),
      { numRuns: 6 }
    );
  }, 30_000);

  it('renders the same palette for the same query', () => {
    fc.assert(
      fc.property(arbFiles(), (files) => {
        resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false });
        setFiles(files);
        setState({ switcherOpen: true });
        for (const query of ['w', 'workspace', 'run', 'the']) {
          const current = render(<QuickSwitcher />);
          type(current.container, query);
          const currentHtml = dialogHtml(current.container);
          current.unmount();
          const reference = render(<ReferenceQuickSwitcher />);
          type(reference.container, query);
          const referenceHtml = dialogHtml(reference.container);
          reference.unmount();
          expect(currentHtml).toBe(referenceHtml);
          expect(currentHtml).not.toBe('');
        }
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('keeps the same hits through an edit that leaves the searched text alone', () => {
    resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false });
    const initial = [
      file('01-alpha.md', ['# Alpha', '', '## Workspace part', '', 'The workspace holds every chapter.', '', '## Other part', '', 'Other words.'].join('\n')),
    ];
    setFiles(initial);
    const edited = [{ ...initial[0], content: `${initial[0].content}\n\nA new line.`, hash: hashText(`${initial[0].content}\n\nA new line.`), mtimeMs: 1 }];
    setFiles(edited);
    for (const query of ['work', 'part', 'other']) {
      expect(searchSpec(getState().spec, query)).toEqual(referenceSearchSpec(getState().spec, query));
    }
  });
});
