import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { afterEach, describe, expect, it } from 'bun:test';
import { cleanup, render } from '@testing-library/react';
import {
  LinkTarget,
  WIKILINK_RE,
  fencedLines,
  hashText,
  resolveLink,
  toLinkTarget,
  type SpecFileData,
} from '../../core';
import { DocumentView } from '../../features/document/DocumentView';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { Markdown } from '../../features/document/Markdown';
import { select } from '../../store/actions';
import { getState, resetState, setFiles, useApp } from '../../store/store';

const WIKI_PREFIX = '#wiki?';

function referenceWikilinksToMarkdown(text: string): string {
  const lines = text.split('\n');
  const skipped = fencedLines(lines);
  const pattern = new RegExp(`(\`+)[^\`]*?\\1|${WIKILINK_RE.source}`, 'g');
  return lines
    .map((line, index) => {
      if (skipped[index] || !line.includes('[[')) return line;
      return line.replace(pattern, (match, ticks: string | undefined, chapter?: string, section?: string, label?: string) => {
        if (ticks) return match;
        const target = toLinkTarget(chapter, section, label);
        if (!target) return match;
        const query = new URLSearchParams();
        if (target.chapter) query.set('c', target.chapter);
        if (target.sectionId) query.set('s', target.sectionId);
        if (!target.label) query.set('auto', '1');
        const shown = target.label ?? `${target.chapter ?? ''}${target.sectionId ? `#${target.sectionId}` : ''}`;
        return `[${shown.replace(/([\\[\]])/g, '\\$1')}](${WIKI_PREFIX}${query.toString()})`;
      });
    })
    .join('\n');
}

function referenceParseWikiHref(href: string): { target: LinkTarget; auto: boolean } | null {
  if (!href.startsWith(WIKI_PREFIX)) return null;
  const query = new URLSearchParams(href.slice(WIKI_PREFIX.length));
  const target = toLinkTarget(query.get('c') ?? undefined, query.get('s') ?? undefined, undefined);
  return target ? { target, auto: query.get('auto') === '1' } : null;
}

function ReferenceWikiLink({ chapterKey, target, auto, children }: { chapterKey: string; target: LinkTarget; auto: boolean; children: ReactNode }) {
  const spec = useApp((state) => state.spec);
  const resolved = resolveLink(spec, chapterKey, target);

  if (resolved.kind === 'broken' || resolved.kind === 'ambiguous') {
    const why =
      resolved.kind === 'ambiguous'
        ? `This link could mean ${resolved.candidates.length} sections: ${resolved.candidates.join(', ')}. Name the chapter to choose one.`
        : 'This link does not point at any section or chapter.';
    return (
      <span className="wikilink is-broken" title={why}>
        {children}
      </span>
    );
  }

  const ref = resolved.kind === 'section' ? resolved.ref : spec.chapterByKey.get(resolved.chapterKey)?.sections[0]?.ref ?? null;
  const title =
    resolved.kind === 'section' ? spec.sectionByRef.get(resolved.ref)?.title : spec.chapterByKey.get(resolved.chapterKey)?.title;
  return (
    <a
      className="wikilink"
      href={ref ? `#/s/${ref}` : undefined}
      title={resolved.kind === 'section' ? resolved.ref : `Chapter ${resolved.chapterKey}`}
      onClick={(event) => {
        event.preventDefault();
        if (ref) select(ref, { scroll: true });
      }}
    >
      {auto && title ? title : children}
    </a>
  );
}

function referenceComponents(chapterKey: string): Components {
  return {
    a({ href, children }) {
      const wiki = href ? referenceParseWikiHref(href) : null;
      if (wiki) {
        return (
          <ReferenceWikiLink chapterKey={chapterKey} target={wiki.target} auto={wiki.auto}>
            {children}
          </ReferenceWikiLink>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
    table({ children }) {
      return (
        <div className="prose-table">
          <table>{children}</table>
        </div>
      );
    },
  };
}

const ReferenceMarkdown = memo(function ReferenceMarkdown({ text, chapterKey, className = 'prose' }: { text: string; chapterKey: string; className?: string }) {
  if (!text.trim()) return null;
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={referenceComponents(chapterKey)}>
        {referenceWikilinksToMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

interface Shape {
  chapters: number;
  sections: number;
  bodies: string[];
}

const arbShape = (): fc.Arbitrary<Shape> =>
  fc
    .record({
      chapters: fc.integer({ min: 1, max: 2 }),
      sections: fc.integer({ min: 1, max: 3 }),
      bodies: fc.array(fc.constantFrom('plain', 'local', 'chapter', 'missing', 'labelled', 'fenced'), { minLength: 1, maxLength: 4 }),
    })
    .map((raw) => ({ chapters: raw.chapters, sections: raw.sections, bodies: raw.bodies }));

const CHAPTER_NAMES = ['alpha', 'beta', 'gamma'];

function bodyFor(kind: string, chapter: number, section: number): string {
  const here = `c${chapter}-s${section}`;
  switch (kind) {
    case 'local':
      return `See [[#${here}]] for the rest.`;
    case 'chapter':
      return `See [[01-beta#c1-s0|the opener]] and [[00-alpha#c0-s0]].`;
    case 'missing':
      return `See [[#nowhere]] and [[99-ghost#gone]].`;
    case 'labelled':
      return `See [[#${here}|this part]] and [[01-beta#c1-s0|named here]].`;
    case 'fenced':
      return ['```', '[[not a link]]', '```', '', `A real [[#${here}]] link.`].join('\n');
    default:
      return `Plain words, with **bold** and \`code\`, in chapter ${chapter}.`;
  }
}

function filesOf(shape: Shape): SpecFileData[] {
  return Array.from({ length: shape.chapters }, (_, chapter) => {
    const parts = [`# Chapter ${chapter}`, '', 'Opening words.'];
    for (let section = 0; section < shape.sections; section++) {
      parts.push('', `## Section ${chapter}-${section} <!-- section:id="c${chapter}-s${section}" -->`, '', bodyFor(shape.bodies[section % shape.bodies.length], chapter, section));
    }
    const content = `${parts.join('\n')}\n`;
    return file(`${String(chapter).padStart(2, '0')}-${CHAPTER_NAMES[chapter]}.md`, content);
  });
}

function normalized(html: string): string {
  return html.replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
}

function linkHtml(root: ParentNode): string[] {
  return [...root.querySelectorAll('.wikilink')].map((element) => normalized(element.outerHTML));
}

function bodyLinks(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.sec .prose .wikilink')].map((element) => normalized(element.outerHTML));
}

function referenceLinks(sections: ReadonlyArray<{ ref: string; body: string; chapterKey: string }>): string[] {
  return sections.flatMap((section) => {
    const host = document.createElement('div');
    const view = render(<ReferenceMarkdown text={section.body} chapterKey={section.chapterKey} />, { container: host });
    const html = linkHtml(view.container);
    view.unmount();
    return html;
  });
}

function openLayout(view: 'document' | 'columns'): void {
  resetState({ phase: 'ready', view: 'document', layout: view === 'columns' ? 'columns' : 'page', contentsOpen: false, marginOpen: false });
}

afterEach(cleanup);

describe('links keep the same markup whether they read the spec from a provider or from the store (perf item 1)', () => {
  it('renders every generated body and title the same as the reference component', () => {
    fc.assert(
      fc.property(arbShape(), fc.nat({ max: 11 }), (shape, pick) => {
        openLayout('document');
        setFiles(filesOf(shape));
        const spec = getState().spec;
        const section = spec.sections[pick % spec.sections.length];
        const current = render(<Markdown text={section.body} chapterKey={section.chapterKey} />);
        const currentHtml = normalized(current.container.innerHTML);
        current.unmount();
        const reference = render(<ReferenceMarkdown text={section.body} chapterKey={section.chapterKey} />);
        expect(currentHtml).toBe(normalized(reference.container.innerHTML));
        reference.unmount();
      }),
      { numRuns: 6 }
    );
  }, 30_000);

  it('keeps the document and columns links the same through selection moves and an edit', () => {
    fc.assert(
      fc.property(arbShape(), fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 1, maxLength: 4 }), (shape, moves) => {
        openLayout('document');
        setFiles(filesOf(shape));
        const view = render(<DocumentView readOnly={false} />);
        const refs = getState().spec.sections.map((section) => section.ref);
        for (const move of moves) select(refs[move % refs.length]);
        const sections = getState().spec.sections;
        expect(bodyLinks(view.container)).toEqual(referenceLinks(sections));
        view.unmount();

        const edited = filesOf(shape).map((entry, index) => {
          if (index !== 0) return entry;
          const content = `${entry.content}\n\nA new sentence with [[#c0-s0|a link]].\n`;
          return { path: entry.path, content, hash: hashText(content), mtimeMs: 1 };
        });
        setFiles(edited);
        const after = render(<DocumentView readOnly={false} />);
        expect(bodyLinks(after.container)).toEqual(referenceLinks(getState().spec.sections));
        after.unmount();
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('keeps the cards links the same through selection moves', () => {
    fc.assert(
      fc.property(arbShape(), fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 1, maxLength: 4 }), (shape, moves) => {
        openLayout('columns');
        setFiles(filesOf(shape));
        const view = render(<ColumnsView readOnly={false} />);
        const refs = getState().spec.sections.map((section) => section.ref);
        for (const move of moves) select(refs[move % refs.length]);
        const links = [...view.container.querySelectorAll('.gcard .prose.prose-card .wikilink')].map((element) => normalized(element.outerHTML));
        expect(links).toEqual(referenceLinks(getState().spec.sections));
        view.unmount();
      }),
      { numRuns: 4 }
    );
  }, 30_000);
});
