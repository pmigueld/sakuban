import React, { useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import { DocumentState } from '../../types';
import { parseQuery, searchDocument } from '../../lib/search';
import { STATUS_META } from '../outliner/card/cardStyles';
import { highlightText } from '../outliner/card/MarkdownView';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { cn } from '@/lib/utils';

export interface PaletteAction {
  id: string;
  label: string;
  group: string;
  icon?: React.ReactNode;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: DocumentState;
  actions: PaletteAction[];
  onSelectCard: (id: string) => void;
  /** Opens the sidebar search with the current query for the full result list. */
  onSearchAll: (query: string) => void;
  /** ⌘↵ on a card result: open that card in the agent studio. */
  onOpenAgent?: (id: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onOpenChange, doc, actions, onSelectCard, onSearchAll, onOpenAgent }) => {
  const [query, setQuery] = useState('');
  const [highlighted, setHighlighted] = useState('');
  const terms = useMemo(() => parseQuery(query).terms, [query]);
  const cardResults = useMemo(() => (query.trim() ? searchDocument(doc, query, 8) : []), [doc, query]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchingActions = actions.filter((a) => {
    const haystack = `${a.label} ${a.group} ${a.keywords ?? ''}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
  const groups = [...new Set(matchingActions.map((a) => a.group))];

  const close = (fn: () => void) => () => {
    onOpenChange(false);
    setQuery('');
    fn();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setQuery('');
      }}
      title="Search and commands"
      description="Search cards or run a command"
      className="sm:max-w-xl"
    >
      <Command
        shouldFilter={false}
        value={highlighted}
        onValueChange={setHighlighted}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onOpenAgent && highlighted.startsWith('card:')) {
            e.preventDefault();
            const id = highlighted.slice(5);
            close(() => onOpenAgent(id))();
          }
        }}
      >
        <CommandInput value={query} onValueChange={setQuery} placeholder="Search cards or type a command…" />
        <CommandList className="max-h-[60vh]">
          <CommandEmpty>No cards or commands match.</CommandEmpty>
          {!query.trim() && (
            <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">
              Search titles and text, an outline number like <span className="font-mono">2.1</span>, or{' '}
              <span className="font-mono">#card-id</span>. {onOpenAgent && <>⌘↵ opens a card in the agent studio.</>}
            </p>
          )}
          {cardResults.length > 0 && (
            <CommandGroup heading="Cards">
              {cardResults.map(({ card, number, snippets }) => {
                const snippet = snippets.find((s) => s.field !== 'title');
                return (
                  <CommandItem key={card.id} value={`card:${card.id}`} onSelect={close(() => onSelectCard(card.id))}>
                    <span className={cn('size-2 shrink-0 rounded-full', STATUS_META[card.status].dot)} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{highlightText(card.title, terms)}</div>
                      {snippet && (
                        <div className="truncate text-xs text-muted-foreground">
                          {snippet.before}
                          <mark className="search-hit">{snippet.match}</mark>
                          {snippet.after}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{number}</span>
                  </CommandItem>
                );
              })}
              <CommandItem value="search-all" onSelect={close(() => onSearchAll(query))}>
                <FileText />
                Show all results for “{query.trim()}” in the sidebar
              </CommandItem>
            </CommandGroup>
          )}
          {groups.map((group, i) => (
            <React.Fragment key={group}>
              {(i > 0 || cardResults.length > 0) && <CommandSeparator />}
              <CommandGroup heading={group}>
                {matchingActions
                  .filter((a) => a.group === group)
                  .map((a) => (
                    <CommandItem key={a.id} value={`action:${a.id}`} onSelect={close(a.run)}>
                      {a.icon}
                      {a.label}
                      {a.shortcut && <CommandShortcut>{a.shortcut}</CommandShortcut>}
                    </CommandItem>
                  ))}
              </CommandGroup>
            </React.Fragment>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  );
};
