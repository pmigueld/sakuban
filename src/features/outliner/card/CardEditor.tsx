import React, { useRef, useEffect } from 'react';
import { CardNode, CardStatus, CardRole } from '../../../types';
import { LinkAutocomplete } from './LinkAutocomplete';

interface CardEditorProps {
  initialTitle: string;
  initialBody: string;
  draftTitle?: string;
  draftBody?: string;
  allCards: Record<string, CardNode>;
  currentCardId: string;
  initialFocusTarget: 'title' | 'body' | null;
  onUpdateDraft: (updates: { title?: string; body?: string; status?: CardStatus; role?: CardRole }) => void;
  onCommit: () => void;
  onCancel: () => void;
}

export const CardEditor: React.FC<CardEditorProps> = ({
  initialTitle,
  initialBody,
  draftTitle,
  draftBody,
  allCards,
  currentCardId,
  initialFocusTarget,
  onUpdateDraft,
  onCommit,
  onCancel,
}) => {
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [autocompleteQuery, setAutocompleteQuery] = React.useState<string | null>(null);
  const [autocompleteIndex, setAutocompleteIndex] = React.useState(0);

  const titleValue = draftTitle ?? initialTitle;
  const bodyValue = draftBody ?? initialBody;

  // Auto-resize textarea seamlessly
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.max(textareaRef.current.scrollHeight, 40)}px`;
    }
  }, [bodyValue]);

  // Initial focus placement (title vs body)
  useEffect(() => {
    if (initialFocusTarget === 'title') {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    } else {
      textareaRef.current?.focus();
    }
  }, [initialFocusTarget]);

  // Filter fuzzy autocomplete suggestions
  const suggestions = React.useMemo(() => {
    if (autocompleteQuery === null) return [];
    const query = autocompleteQuery.toLowerCase().trim();
    return Object.values(allCards)
      .filter((c) => c.id !== currentCardId && (c.title.toLowerCase().includes(query) || c.id.toLowerCase().includes(query)))
      .slice(0, 5);
  }, [allCards, autocompleteQuery, currentCardId]);

  // Handle inserting wiki-link
  const handleInsertLink = (targetCard: CardNode) => {
    const textarea = textareaRef.current;
    const body = bodyValue;
    const cursor = textarea?.selectionStart ?? body.length;
    const textBefore = body.slice(0, cursor);
    const textAfter = body.slice(cursor);
    const lastBracketIdx = textBefore.lastIndexOf('[[');

    const linkText = `[[#${targetCard.id}|${targetCard.title}]]`;
    const newBody =
      lastBracketIdx !== -1
        ? textBefore.slice(0, lastBracketIdx) + linkText + textAfter
        : body + ' ' + linkText;

    onUpdateDraft({ body: newBody });
    setAutocompleteQuery(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Autocomplete dropdown navigation
    if (autocompleteQuery !== null && suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAutocompleteIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAutocompleteIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleInsertLink(suggestions[autocompleteIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAutocompleteQuery(null);
        return;
      }
    }

    // Commit shortcut: Mod+Enter
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onCommit();
      return;
    }

    // Cancel shortcut: Escape
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
      return;
    }
  };

  const handleBodyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newBody = e.target.value;
    onUpdateDraft({ body: newBody });

    // Check for [[ autocomplete trigger
    const cursor = e.target.selectionStart;
    const textBeforeCursor = newBody.slice(0, cursor);
    const lastDoubleBracket = textBeforeCursor.lastIndexOf('[[');

    if (lastDoubleBracket !== -1) {
      const queryText = textBeforeCursor.slice(lastDoubleBracket + 2);
      if (!queryText.includes(']') && !queryText.includes('\n')) {
        setAutocompleteQuery(queryText);
        setAutocompleteIndex(0);
        return;
      }
    }
    setAutocompleteQuery(null);
  };

  const handleContainerBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    // Keep editing if focus moved inside the container or autocomplete popover
    if (
      containerRef.current &&
      e.relatedTarget &&
      (containerRef.current.contains(e.relatedTarget as Node) ||
        (e.relatedTarget as HTMLElement).closest('.autocomplete-popover'))
    ) {
      return;
    }
  };

  return (
    <div
      ref={containerRef}
      className="space-y-1.5"
      onBlur={handleContainerBlur}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Seamless Title Input — looks identical to the heading */}
      <input
        ref={titleInputRef}
        type="text"
        value={titleValue}
        onChange={(e) => onUpdateDraft({ title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            textareaRef.current?.focus();
            return;
          }
          handleKeyDown(e);
        }}
        placeholder="Card Title..."
        className="w-full text-sm md:text-[15px] font-bold text-stone-900 dark:text-zinc-100 bg-transparent border-0 outline-none p-0 focus:ring-0 leading-snug tracking-tight placeholder:text-stone-400 dark:placeholder:text-zinc-500 cursor-text"
      />

      {/* Seamless Body Textarea */}
      <div className="relative">
        <textarea
          ref={textareaRef}
          value={bodyValue}
          onChange={handleBodyChange}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && bodyValue === '' && titleInputRef.current) {
              titleInputRef.current.focus();
            }
            handleKeyDown(e);
          }}
          placeholder="Write your thoughts... (Markdown supported, type [[ to link)"
          rows={1}
          className="w-full text-xs md:text-[13px] text-stone-700 dark:text-zinc-300 bg-transparent border-0 outline-none p-0 focus:ring-0 leading-relaxed resize-none custom-horizontal-scroll placeholder:text-stone-400/80 dark:placeholder:text-zinc-600 overflow-hidden cursor-text"
        />

        {/* Fuzzy Link Autocomplete Popover */}
        {autocompleteQuery !== null && (
          <LinkAutocomplete
            suggestions={suggestions}
            selectedIndex={autocompleteIndex}
            onSelect={handleInsertLink}
          />
        )}
      </div>

      {/* Minimal editing hint indicator */}
      <div className="flex items-center justify-between pt-1 text-[10px] text-stone-400 dark:text-zinc-500 select-none">
        <span>
          <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 px-1 py-0.5 rounded">Mod+Enter</kbd> or click outside to finish
        </span>
        <button
          type="button"
          onClick={onCommit}
          className="text-amber-600 dark:text-amber-400 hover:underline font-medium cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );
};
