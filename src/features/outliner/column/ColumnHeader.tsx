import React from 'react';
import { CardNode } from '../../../types';
import { Plus } from 'lucide-react';

export interface ColumnHeaderProps {
  columnIndex: number;
  columnTitle: string;
  parentCard: CardNode | null;
  onAddChild: (parentCardId: string) => void;
  onAddRootCard?: () => void;
}

export const ColumnHeader: React.FC<ColumnHeaderProps> = ({
  columnIndex,
  columnTitle,
  parentCard,
  onAddChild,
  onAddRootCard,
}) => {
  return (
    <div className="sticky top-0 z-40 flex items-center justify-between px-3.5 py-2 bg-stone-200/95 dark:bg-zinc-900/95 backdrop-blur-xs border border-stone-300/90 dark:border-zinc-800/90 rounded-t-[4px] shrink-0 miller-column-header mb-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className="skeuo-recessed font-mono text-[11px] font-bold text-amber-700 dark:text-amber-400 bg-amber-100/80 dark:bg-amber-950/70 px-1.5 py-0.5 rounded-[3px] tabular-numbers">
          Col {columnIndex + 1}
        </span>
        <span
          className="text-xs font-semibold text-stone-700 dark:text-zinc-300 truncate"
          title={columnTitle}
        >
          {columnTitle}
        </span>
      </div>

      <div className="flex items-center gap-1">
        {parentCard ? (
          <button
            type="button"
            onClick={() => onAddChild(parentCard.id)}
            className="skeuo-btn inline-flex items-center gap-1 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:text-amber-700 dark:hover:text-amber-400 px-2 py-0.5 rounded-[3px] transition-all cursor-pointer"
            title="Add child card to active parent"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Card</span>
          </button>
        ) : (
          onAddRootCard && (
            <button
              type="button"
              onClick={onAddRootCard}
              className="skeuo-btn inline-flex items-center gap-1 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:text-amber-700 dark:hover:text-amber-400 px-2 py-0.5 rounded-[3px] transition-all cursor-pointer"
              title="Add Root card (Column 1)"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Card</span>
            </button>
          )
        )}
      </div>
    </div>
  );
};
