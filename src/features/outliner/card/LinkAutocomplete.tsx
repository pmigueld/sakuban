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
    <div className="autocomplete-popover absolute left-0 top-full mt-1 z-40 w-72 max-h-56 overflow-y-auto bg-white dark:bg-zinc-900 rounded-lg shadow-xl border border-stone-200 dark:border-zinc-700 py-1 text-xs">
      <div className="px-2.5 py-1 text-[10px] font-mono uppercase text-stone-400 dark:text-zinc-500 border-b border-stone-100 dark:border-zinc-800 flex items-center justify-between">
        <span>Link to Card (`[[`)</span>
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
              ? 'bg-amber-50 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200'
              : 'hover:bg-stone-50 dark:hover:bg-zinc-800/50 text-stone-700 dark:text-zinc-300'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <span className="text-amber-600 dark:text-amber-400 font-mono text-[10px]">#</span>
            <span className="font-medium truncate">{s.title}</span>
          </div>
          <span className="text-[10px] text-stone-400 dark:text-zinc-500 truncate font-mono">
            id: {s.id}
          </span>
        </button>
      ))}
    </div>
  );
};
