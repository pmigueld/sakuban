import { memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { LinkTarget, WIKILINK_RE, fencedLines, resolveLink, toLinkTarget } from '../../core';
import { desktop, isDesktop } from '../../desktop/bridge';
import { notify, select } from '../../store/actions';
import { useApp } from '../../store/store';

const WIKI_PREFIX = '#wiki?';

/**
 * Turns `[[chapter#section|label]]` into ordinary markdown links the renderer understands, leaving
 * code untouched. The link target travels in the URL fragment and is resolved when it is drawn.
 */
export function wikilinksToMarkdown(text: string): string {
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

function parseWikiHref(href: string): { target: LinkTarget; auto: boolean } | null {
  if (!href.startsWith(WIKI_PREFIX)) return null;
  const query = new URLSearchParams(href.slice(WIKI_PREFIX.length));
  const target = toLinkTarget(query.get('c') ?? undefined, query.get('s') ?? undefined, undefined);
  return target ? { target, auto: query.get('auto') === '1' } : null;
}

/** A link to a section or chapter. Shows the target's title unless the author gave the link its own text. */
function WikiLink({ chapterKey, target, auto, children }: { chapterKey: string; target: LinkTarget; auto: boolean; children: ReactNode }) {
  const spec = useApp((s) => s.spec);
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

function components(chapterKey: string): Components {
  return {
    a({ href, children }) {
      const wiki = href ? parseWikiHref(href) : null;
      if (wiki) {
        return (
          <WikiLink chapterKey={chapterKey} target={wiki.target} auto={wiki.auto}>
            {children}
          </WikiLink>
        );
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(event) => {
            // The desktop window never leaves the interface: the shell hands a web link to the author's browser.
            if (!isDesktop()) return;
            event.preventDefault();
            if (href) desktop.openExternal(href).catch((error: unknown) => notify('error', typeof error === 'string' ? error : 'That link could not be opened'));
          }}
        >
          {children}
        </a>
      );
    },
  };
}

interface MarkdownProps {
  text: string;
  /** Chapter the text belongs to, for resolving same-chapter links. */
  chapterKey: string;
  className?: string;
}

/**
 * Renders markdown as React elements. Raw HTML in the source is never turned into markup: the
 * specification is written by agents and by other people, and this page can start processes.
 */
export const Markdown = memo(function Markdown({ text, chapterKey, className = 'prose' }: MarkdownProps) {
  if (!text.trim()) return null;
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components(chapterKey)}>
        {wikilinksToMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
});

const INLINE = ['em', 'strong', 'code', 'del', 'a'];

/** A heading's text: inline formatting only, never block elements. */
export const InlineMarkdown = memo(function InlineMarkdown({ text, chapterKey }: { text: string; chapterKey: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} allowedElements={INLINE} unwrapDisallowed components={components(chapterKey)}>
      {wikilinksToMarkdown(text)}
    </ReactMarkdown>
  );
});
