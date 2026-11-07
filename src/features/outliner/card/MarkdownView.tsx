import React from 'react';
import { LINK_REGEX } from '../../../lib/markdownEngine';
import { highlightSegments } from '../../../lib/search';
import { cn } from '@/lib/utils';

export interface MarkdownViewProps {
  content: string;
  onLinkClick?: (cardId: string) => void;
  readOnly?: boolean;
  className?: string;
  /** Search terms to highlight in the rendered text. */
  highlight?: string[];
  /** Text shown when the content is empty (omit to render nothing). */
  emptyText?: string;
}

/**
 * Lightweight, safe Markdown renderer (no HTML) with interactive [[#id|Title]] links,
 * fenced code blocks, headings, task lists, lists, quotes, tables and inline emphasis.
 */
export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  onLinkClick,
  readOnly = false,
  className = '',
  highlight,
  emptyText = 'No content',
}) => {
  if (!content.trim()) {
    if (readOnly || !emptyText) return null;
    return <p className="text-xs italic text-muted-foreground">{emptyText}</p>;
  }

  const inline = (text: string) => renderInline(text, onLinkClick, readOnly, highlight);
  const blocks = groupBlocks(content.split('\n'));

  return (
    <div
      data-text-selectable="true"
      className={cn('space-y-1 text-[13px] leading-relaxed text-card-foreground/85', readOnly && 'select-text', className)}
    >
      {blocks.map((block, idx) => {
        if (block.kind === 'table') {
          const rows = block.lines
            .filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l)) // separator row
            .map((l) => l.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim()));
          const cols = Math.max(...rows.map((r) => r.length));
          return (
            <div
              key={idx}
              className="grid gap-x-3 text-[12px]"
              style={{ gridTemplateColumns: cols > 1 ? `fit-content(40%) repeat(${cols - 1}, minmax(0, 1fr))` : 'minmax(0, 1fr)' }}
            >
              {rows.map((row, r) =>
                Array.from({ length: cols }, (_, c) => (
                  <span
                    key={`${r}-${c}`}
                    className={cn('border-b border-border/60 py-1 break-words', r === 0 && 'font-medium text-muted-foreground')}
                  >
                    {inline(row[c] ?? '')}
                  </span>
                ))
              )}
            </div>
          );
        }
        if (block.kind === 'code') {
          return (
            <pre
              key={idx}
              className="thin-scrollbar overflow-x-auto rounded-md border bg-muted/60 px-2.5 py-2 font-mono text-[11.5px] leading-snug text-foreground"
            >
              <code>{block.lines.join('\n')}</code>
            </pre>
          );
        }
        const line = block.lines[0];

        const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
        if (heading) {
          return (
            <div key={idx} className="pt-1 font-semibold text-foreground">
              {inline(heading[2])}
            </div>
          );
        }

        const task = line.trim().match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
        if (task) {
          const checked = task[1] !== ' ';
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5">
              <span
                aria-label={checked ? 'done' : 'open'}
                className={cn(
                  'mt-[3px] grid size-3.5 shrink-0 place-items-center rounded-[3px] border text-[9px] leading-none',
                  checked ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-muted-foreground/50'
                )}
              >
                {checked ? '✓' : ''}
              </span>
              <div className={cn('flex-1', checked && 'text-muted-foreground line-through')}>{inline(task[2])}</div>
            </div>
          );
        }

        if (/^\s*[-*]\s+/.test(line)) {
          const depth = Math.min(3, Math.floor((line.match(/^\s*/)?.[0].length ?? 0) / 2));
          return (
            <div key={idx} className="flex items-start gap-1.5" style={{ paddingLeft: 2 + depth * 12 }}>
              <span className="select-none text-muted-foreground">•</span>
              <div className="flex-1">{inline(line.trim().replace(/^[-*]\s+/, ''))}</div>
            </div>
          );
        }

        const numMatch = line.trim().match(/^(\d+)\.\s+(.*)$/);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5">
              <span className="select-none font-mono text-[11px] text-muted-foreground">{numMatch[1]}.</span>
              <div className="flex-1">{inline(numMatch[2])}</div>
            </div>
          );
        }

        if (line.trim().startsWith('> ')) {
          return (
            <div key={idx} className="border-l-2 pl-2 italic text-muted-foreground">
              {inline(line.trim().slice(2))}
            </div>
          );
        }

        if (!line.trim()) return <div key={idx} className="h-1" />;

        return <div key={idx}>{inline(line)}</div>;
      })}
    </div>
  );
};

type Block = { kind: 'line' | 'code' | 'table'; lines: string[] };

/** Groups fenced code blocks (``` or ~~~) so their contents render verbatim. */
function groupBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let fence: { char: string; len: number; lines: string[] } | null = null;
  for (const line of lines) {
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        blocks.push({ kind: 'code', lines: fence.lines });
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (open) fence = { char: open[1][0], len: open[1].length, lines: [] };
    else if (/^\s*\|.*\|\s*$/.test(line)) {
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'table') last.lines.push(line);
      else blocks.push({ kind: 'table', lines: [line] });
    } else blocks.push({ kind: 'line', lines: [line] });
  }
  if (fence) blocks.push({ kind: 'code', lines: fence.lines });
  return blocks;
}

function renderInline(
  text: string,
  onLinkClick?: (cardId: string) => void,
  readOnly = false,
  highlight?: string[]
): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;

  Array.from(text.matchAll(LINK_REGEX)).forEach((match, i) => {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      parts.push(<span key={`t-${lastIndex}`}>{renderFormatting(text.substring(lastIndex, matchIndex), highlight)}</span>);
    }
    const cardId = match[1];
    const linkTitle = match[2] || cardId;
    parts.push(
      readOnly ? (
        <span key={`l-${i}`} className="font-medium text-primary underline decoration-primary/40 underline-offset-2">
          {linkTitle}
        </span>
      ) : (
        <button
          key={`l-${i}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onLinkClick?.(cardId);
          }}
          className="mx-0.5 inline-flex max-w-[200px] items-baseline gap-0.5 rounded-sm px-0.5 font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:bg-primary/10 cursor-pointer"
          title={`Go to card ${cardId}`}
        >
          <span className="opacity-60">#</span>
          <span className="truncate">{highlightText(linkTitle, highlight)}</span>
        </button>
      )
    );
    lastIndex = matchIndex + match[0].length;
  });

  if (lastIndex < text.length) {
    parts.push(<span key={`t-${lastIndex}`}>{renderFormatting(text.substring(lastIndex), highlight)}</span>);
  }
  return parts;
}

function renderFormatting(str: string, highlight?: string[]): React.ReactNode {
  const tokens = str.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return tokens.map((token, idx) => {
    if (token.length > 1 && token.startsWith('`') && token.endsWith('`')) {
      return (
        <code key={idx} className="rounded-sm bg-muted px-1 font-mono text-[11.5px] text-foreground">
          {highlightText(token.slice(1, -1), highlight)}
        </code>
      );
    }
    if (token.length > 3 && token.startsWith('**') && token.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {highlightText(token.slice(2, -2), highlight)}
        </strong>
      );
    }
    if (token.length > 1 && token.startsWith('*') && token.endsWith('*')) {
      return <em key={idx}>{highlightText(token.slice(1, -1), highlight)}</em>;
    }
    return <React.Fragment key={idx}>{highlightText(token, highlight)}</React.Fragment>;
  });
}

export function highlightText(text: string, terms?: string[]): React.ReactNode {
  if (!terms?.length) return text;
  return highlightSegments(text, terms).map((seg, i) =>
    seg.hit ? (
      <mark key={i} className="search-hit">
        {seg.text}
      </mark>
    ) : (
      <React.Fragment key={i}>{seg.text}</React.Fragment>
    )
  );
}
