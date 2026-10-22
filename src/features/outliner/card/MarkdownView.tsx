import React from 'react';
import { LINK_REGEX } from '../../../lib/markdownEngine';

export interface MarkdownViewProps {
  content: string;
  onLinkClick?: (cardId: string) => void;
  readOnly?: boolean;
  className?: string;
}

/**
 * Lightweight, safe Markdown renderer with interactive [[#id|Title]] pill support
 */
export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  onLinkClick,
  readOnly = false,
  className = '',
}) => {
  if (!content.trim()) {
    if (readOnly) return null;
    return <p className="text-xs italic text-stone-400 dark:text-zinc-500">No content</p>;
  }

  const lines = content.split('\n');

  return (
    <div
      data-text-selectable="true"
      className={`space-y-1.5 text-xs text-stone-700 dark:text-zinc-300 leading-relaxed ${
        readOnly ? 'cursor-text select-text' : ''
      } ${className}`}
    >
      {lines.map((line, idx) => {
        // Bullet list item
        if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
          const listText = line.trim().replace(/^[-*]\s+/, '');
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="text-stone-400 dark:text-zinc-500 select-none">•</span>
              <div className="flex-1">{renderInline(listText, onLinkClick, readOnly)}</div>
            </div>
          );
        }

        // Numbered list
        const numMatch = line.trim().match(/^(\d+)\.\s+(.*)$/);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="text-stone-400 dark:text-zinc-500 font-mono text-[11px] select-none">
                {numMatch[1]}.
              </span>
              <div className="flex-1">{renderInline(numMatch[2], onLinkClick, readOnly)}</div>
            </div>
          );
        }

        // Quote
        if (line.trim().startsWith('> ')) {
          return (
            <div
              key={idx}
              className="pl-2 border-l border-stone-300 dark:border-zinc-700 text-stone-500 dark:text-zinc-400 italic text-[11px]"
            >
              {renderInline(line.trim().slice(2), onLinkClick, readOnly)}
            </div>
          );
        }

        // Empty line
        if (!line.trim()) {
          return <div key={idx} className="h-1" />;
        }

        return <div key={idx}>{renderInline(line, onLinkClick, readOnly)}</div>;
      })}
    </div>
  );
};

function renderInline(
  text: string,
  onLinkClick?: (cardId: string) => void,
  readOnly = false
): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;

  const matches = Array.from(text.matchAll(LINK_REGEX));

  matches.forEach((match, i) => {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      parts.push(
        <span key={`text-${lastIndex}`}>
          {renderFormatting(text.substring(lastIndex, matchIndex))}
        </span>
      );
    }

    const cardId = match[1];
    const linkTitle = match[2] || cardId;

    if (readOnly) {
      parts.push(
        <span
          key={`link-${i}-${cardId}`}
          className="font-medium text-amber-800 dark:text-amber-300 underline decoration-amber-400/50 underline-offset-2 cursor-text select-text"
        >
          {linkTitle}
        </span>
      );
    } else {
      parts.push(
        <button
          key={`link-${i}-${cardId}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onLinkClick?.(cardId);
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 my-0.5 mx-0.5 rounded text-[11px] font-medium bg-amber-100/80 hover:bg-amber-200/90 text-amber-900 dark:bg-amber-950/60 dark:hover:bg-amber-900/80 dark:text-amber-300 border border-amber-300/60 dark:border-amber-700/60 transition-colors shadow-2xs group cursor-pointer"
          title={`Jump to card: ${cardId}`}
        >
          <span className="text-[10px] text-amber-600 dark:text-amber-400 group-hover:underline">#</span>
          <span className="truncate max-w-[140px]">{linkTitle}</span>
        </button>
      );
    }

    lastIndex = matchIndex + match[0].length;
  });

  if (lastIndex < text.length) {
    parts.push(
      <span key={`text-${lastIndex}`}>
        {renderFormatting(text.substring(lastIndex))}
      </span>
    );
  }

  return parts;
}

function renderFormatting(str: string): React.ReactNode {
  const tokens = str.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('`') && token.endsWith('`')) {
      return (
        <code
          key={idx}
          className="px-1 py-0.2 rounded bg-stone-200/70 dark:bg-zinc-800 text-[11px] font-mono text-stone-800 dark:text-zinc-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith('**') && token.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-stone-900 dark:text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('*') && token.endsWith('*')) {
      return (
        <em key={idx} className="italic text-stone-700 dark:text-zinc-300">
          {token.slice(1, -1)}
        </em>
      );
    }
    return token;
  });
}
