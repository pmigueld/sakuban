import React, { useRef, useEffect } from 'react';
import { CardNode, DraftPatch } from '../../../types';
import { LinkAutocomplete } from './LinkAutocomplete';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useCanvasActions } from '../canvas/canvasActions';

interface CardEditorProps {
  initialTitle: string;
  initialBody: string;
  draftTitle?: string;
  draftBody?: string;
  allCards: Record<string, CardNode>;
  currentCardId: string;
  isDocRoot?: boolean;
  /** Current acceptance / outcome / dependency values (draft over saved card). */
  details?: { acceptance?: string; outcome?: string; dependsOn?: string[] };
  initialFocusTarget: 'title' | 'body' | null;
  onUpdateDraft: (updates: DraftPatch) => void;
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
  isDocRoot = false,
  details,
  initialFocusTarget,
  onUpdateDraft,
  onCommit,
  onCancel,
}) => {
  const { splitCard } = useCanvasActions();
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [autocompleteQuery, setAutocompleteQuery] = React.useState<string | null>(null);
  const [autocompleteIndex, setAutocompleteIndex] = React.useState(0);

  const titleValue = draftTitle ?? initialTitle;
  const bodyValue = draftBody ?? initialBody;
  const [depsText, setDepsText] = React.useState((details?.dependsOn ?? []).join(', '));
  const unknownDeps = depsText
    .split(',')
    .map((d) => d.trim())
    .filter((d) => d && (!allCards[d] || d === currentCardId));

  // Auto-resize textarea seamlessly
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.max(textareaRef.current.scrollHeight, 40)}px`;
    }
  }, [bodyValue]);

  // Initial focus placement (title vs body)
  useEffect(() => {
    if (isDocRoot || initialFocusTarget === 'title') {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    } else {
      textareaRef.current?.focus();
    }
  }, [initialFocusTarget, isDocRoot]);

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

  const fieldClass = 'min-h-0 resize-none px-2 py-1 text-[12.5px] leading-relaxed';

  return (
    <div ref={containerRef} className="space-y-2" onBlur={handleContainerBlur} onClick={(e) => e.stopPropagation()}>
      <input
        ref={titleInputRef}
        type="text"
        value={titleValue}
        onChange={(e) => onUpdateDraft({ title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            textareaRef.current?.focus();
            return;
          }
          handleKeyDown(e);
        }}
        placeholder={isDocRoot ? 'Document title' : 'Card title'}
        className="w-full border-0 border-b border-dashed bg-transparent p-0 pb-1 text-[15px] font-semibold leading-snug tracking-tight text-foreground outline-none placeholder:text-muted-foreground focus:border-primary"
      />

      <div className="relative">
        <textarea
          ref={textareaRef}
          value={bodyValue}
          onChange={isDocRoot ? (e) => onUpdateDraft({ body: e.target.value }) : handleBodyChange}
          onKeyDown={(e) => {
            if (!isDocRoot && e.key === 'Backspace' && bodyValue === '' && titleInputRef.current) {
              titleInputRef.current.focus();
            }
            // Alt+Enter or Mod+J: split the card at the cursor.
            const splitKey = (e.key === 'Enter' && e.altKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j');
            if (!isDocRoot && splitCard && splitKey && autocompleteQuery === null) {
              e.preventDefault();
              splitCard(e.currentTarget.selectionStart);
              return;
            }
            handleKeyDown(e);
          }}
          placeholder={
            isDocRoot
              ? 'Document brief: goals, conventions and context every agent should see…'
              : 'Write in Markdown. Type [[ to link another card.'
          }
          rows={2}
          className="w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] leading-relaxed text-card-foreground outline-none placeholder:text-muted-foreground"
        />
        {!isDocRoot && autocompleteQuery !== null && (
          <LinkAutocomplete suggestions={suggestions} selectedIndex={autocompleteIndex} onSelect={handleInsertLink} />
        )}
      </div>

      {!isDocRoot && (
        <Collapsible defaultOpen={!!(details?.acceptance || details?.outcome || details?.dependsOn?.length)}>
          <CollapsibleTrigger className="group/details inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer">
            <ChevronRight className="size-3 transition-transform group-data-[state=open]/details:rotate-90" />
            Acceptance, outcome &amp; dependencies
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-2.5">
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Acceptance criteria</Label>
              <Textarea
                value={details?.acceptance ?? ''}
                onChange={(e) => onUpdateDraft({ acceptance: e.target.value })}
                onKeyDown={handleKeyDown}
                rows={2}
                placeholder="- [ ] What must be true for this slice to be done"
                className={fieldClass}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Outcome</Label>
              <Textarea
                value={details?.outcome ?? ''}
                onChange={(e) => onUpdateDraft({ outcome: e.target.value })}
                onKeyDown={handleKeyDown}
                rows={2}
                placeholder="What was delivered, where, and anything left open"
                className={fieldClass}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Depends on (card ids, comma-separated)</Label>
              <Input
                type="text"
                value={depsText}
                list={`dep-options-${currentCardId}`}
                onChange={(e) => {
                  setDepsText(e.target.value);
                  onUpdateDraft({
                    dependsOn: e.target.value
                      .split(',')
                      .map((d) => d.trim())
                      .filter(Boolean),
                  });
                }}
                onKeyDown={handleKeyDown}
                placeholder="e.g. db-schema, auth-api"
                className="h-7 font-mono text-[12px]"
              />
              <datalist id={`dep-options-${currentCardId}`}>
                {Object.values(allCards)
                  .filter((c) => c.id !== currentCardId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </datalist>
              {unknownDeps.length > 0 && (
                <span className="font-mono text-[11px] text-destructive">ignored: {unknownDeps.join(', ')}</span>
              )}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      <div className="flex items-center justify-between border-t pt-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Kbd>⌘</Kbd>
          <Kbd>↵</Kbd>
          save
          <Kbd className="ml-1.5">Esc</Kbd>
          cancel
        </span>
        <Button type="button" size="xs" onClick={onCommit}>
          Save
        </Button>
      </div>
    </div>
  );
};
