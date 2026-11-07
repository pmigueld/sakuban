import React, { useEffect, useMemo, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { DocumentState } from '../../types';
import { parseQuery, searchDocument } from '../../lib/search';
import { STATUS_META } from '../outliner/card/cardStyles';
import { highlightText } from '../outliner/card/MarkdownView';
import { Button } from '@/components/ui/button';
import { SidebarGroup, SidebarGroupContent, SidebarInput } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

interface SearchPanelProps {
  doc: DocumentState;
  query: string;
  onQueryChange: (query: string) => void;
  activeCardId: string;
  onSelectCard: (id: string) => void;
  /** Incremented to request focus on the search box (e.g. from ⌘⇧F). */
  focusToken?: number;
}

const FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  id: 'Id',
  body: 'Body',
  acceptance: 'Acceptance',
  outcome: 'Outcome',
  log: 'Log',
};

export const SearchPanel: React.FC<SearchPanelProps> = ({ doc, query, onQueryChange, activeCardId, onSelectCard, focusToken }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusToken) inputRef.current?.focus();
  }, [focusToken]);

  const results = useMemo(() => searchDocument(doc, query, 100), [doc, query]);
  const terms = useMemo(() => parseQuery(query).terms, [query]);

  return (
    <SidebarGroup className="min-h-0">
      <SidebarGroupContent className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <SidebarInput
            ref={inputRef}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onQueryChange('');
              if (e.key === 'Enter' && results[0]) onSelectCard(results[0].card.id);
            }}
            placeholder="Search cards…"
            className="pl-7 pr-7"
            aria-label="Search cards"
          />
          {query && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              onClick={() => onQueryChange('')}
              aria-label="Clear search"
            >
              <X />
            </Button>
          )}
        </div>

        {!query.trim() ? (
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            Searches titles, ids, bodies, acceptance criteria, outcomes and log notes. Use{' '}
            <code className="rounded bg-sidebar-accent px-1">"exact phrase"</code>,{' '}
            <code className="rounded bg-sidebar-accent px-1">status:ready</code>,{' '}
            <code className="rounded bg-sidebar-accent px-1">role:task</code> or{' '}
            <code className="rounded bg-sidebar-accent px-1">owner:agent-1</code>, an outline number like{' '}
            <code className="rounded bg-sidebar-accent px-1">2.1</code> or{' '}
            <code className="rounded bg-sidebar-accent px-1">#card-id</code>.
          </p>
        ) : (
          <>
            <p className="px-1 text-[11px] text-muted-foreground">
              {results.length === 0 ? 'No matches' : `${results.length} ${results.length === 1 ? 'card' : 'cards'}`}
            </p>
            <ul className="space-y-0.5">
              {results.map(({ card, number, snippets }) => (
                <li key={card.id}>
                  <button
                    type="button"
                    onClick={() => onSelectCard(card.id)}
                    className={cn(
                      'w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-sidebar-accent cursor-pointer',
                      card.id === activeCardId && 'bg-sidebar-accent'
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={cn('size-2 shrink-0 rounded-full', STATUS_META[card.status].dot)} />
                      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">{highlightText(card.title, terms)}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{number}</span>
                    </div>
                    {snippets
                      .filter((s) => s.field !== 'title')
                      .slice(0, 2)
                      .map((s, i) => (
                        <div key={i} className="mt-0.5 line-clamp-2 pl-3.5 text-muted-foreground">
                          <span className="mr-1 text-[11px] font-medium opacity-70">{FIELD_LABEL[s.field]}</span>
                          {s.before}
                          <mark className="search-hit">{s.match}</mark>
                          {s.after}
                        </div>
                      ))}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
};
