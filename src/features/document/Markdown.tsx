import { memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { LinkTarget, SpecWorkspace, WIKILINK_RE, fencedLines, resolveLink, toLinkTarget } from '../../core';
import { desktop, isDesktop } from '../../desktop/bridge';
import { notify, select } from '../../store/actions';
import { useProvidedSpec, useStoredSpec } from '../../store/specContext';

const WIKI_PREFIX = '#wiki?';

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

interface WikiLinkProps {
  chapterKey: string;
  target: LinkTarget;
  auto: boolean;
  children: ReactNode;
}

function ResolvedWikiLink({ spec, chapterKey, target, auto, children }: WikiLinkProps & { spec: SpecWorkspace }) {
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

function StoredWikiLink(props: WikiLinkProps) {
  const spec = useStoredSpec();
  return <ResolvedWikiLink spec={spec} {...props} />;
}

function WikiLink(props: WikiLinkProps) {
  const spec = useProvidedSpec();
  return spec === null ? <StoredWikiLink {...props} /> : <ResolvedWikiLink spec={spec} {...props} />;
}

const PLUGINS = [remarkGfm];

const componentsByChapter = new Map<string, Components>();
const COMPONENTS_LIMIT = 400;

function componentsFor(chapterKey: string): Components {
  const known = componentsByChapter.get(chapterKey);
  if (known) return known;
  const made = components(chapterKey);
  if (componentsByChapter.size >= COMPONENTS_LIMIT) componentsByChapter.clear();
  componentsByChapter.set(chapterKey, made);
  return made;
}

const renderedText = new Map<string, ReactNode>();
const RENDERED_LIMIT = 8000;

function cacheKey(kind: string, chapterKey: string, className: string, text: string): string {
  return `${kind}\u0000${chapterKey}\u0000${className}\u0000${text}`;
}

function renderMarkdown(text: string, chapterKey: string, className: string): ReactNode {
  const key = cacheKey('block', chapterKey, className, text);
  const known = renderedText.get(key);
  if (known !== undefined) return known;
  const element = (
    <div className={className}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={componentsFor(chapterKey)}>
        {wikilinksToMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
  if (renderedText.size >= RENDERED_LIMIT) renderedText.clear();
  renderedText.set(key, element);
  return element;
}

function renderInline(text: string, chapterKey: string): ReactNode {
  const key = cacheKey('inline', chapterKey, '', text);
  const known = renderedText.get(key);
  if (known !== undefined) return known;
  const element = (
    <ReactMarkdown remarkPlugins={PLUGINS} allowedElements={INLINE} unwrapDisallowed components={componentsFor(chapterKey)}>
      {wikilinksToMarkdown(text)}
    </ReactMarkdown>
  );
  if (renderedText.size >= RENDERED_LIMIT) renderedText.clear();
  renderedText.set(key, element);
  return element;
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
            if (!isDesktop()) return;
            event.preventDefault();
            if (href) desktop.openExternal(href).catch((error: unknown) => notify('error', typeof error === 'string' ? error : 'That link could not be opened'));
          }}
        >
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

export const Markdown = memo(function Markdown({ text, chapterKey, className = 'prose' }: { text: string; chapterKey: string; className?: string }) {
  if (!text.trim()) return null;
  return renderMarkdown(text, chapterKey, className);
});

const INLINE = ['em', 'strong', 'code', 'del', 'a'];

export const InlineMarkdown = memo(function InlineMarkdown({ text, chapterKey }: { text: string; chapterKey: string }) {
  return renderInline(text, chapterKey);
});
