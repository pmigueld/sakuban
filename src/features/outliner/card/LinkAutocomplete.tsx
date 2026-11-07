import React from 'react';
import { CardNode } from '../../../types';

interface LinkAutocompleteProps {
  suggestions: CardNode[];
  selectedIndex: number;
  onSelect: (target: CardNode) => void;
}

export const LinkAutocomplete: React.FC<LinkAutocompleteProps> = ({
  suggestions,
  selectedIndex,
  onSelect,
}) => {
  if (suggestions.length === 0) return null;

  return (
    <div className="autocomplete-popover thin-scrollbar absolute left-0 top-full z-40 mt-1 max-h-56 w-72 overflow-y-auto rounded-lg border bg-popover py-1 text-xs text-popover-foreground shadow-lg">
      <div className="flex items-center justify-between border-b px-2.5 py-1 text-[11px] text-muted-foreground">
        <span>Link to a card</span>
        <span>{suggestions.length} matches</span>
      </div>
      {suggestions.map((s, idx) => (
        <button
          key={s.id}
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(s);
          }}
          className={`w-full text-left px-2.5 py-1.5 flex flex-col gap-0.5 transition-colors cursor-pointer ${
            idx === selectedIndex
              ? 'bg-accent text-accent-foreground'
              : 'hover:bg-accent/60'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-[11px] text-primary">#</span>
            <span className="font-medium truncate">{s.title}</span>
          </div>
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            id: {s.id}
          </span>
        </button>
      ))}
    </div>
  );
};
