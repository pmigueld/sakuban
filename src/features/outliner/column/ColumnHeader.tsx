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
    <div className="sticky top-0 z-40 flex items-center justify-between px-3.5 py-2 bg-stone-200/90 dark:bg-zinc-900/90 backdrop-blur-xs border-b border-stone-300/80 dark:border-zinc-800/80 shrink-0 miller-column-header shadow-2xs mb-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-mono text-xs font-bold text-amber-600 dark:text-amber-400 bg-amber-100/90 dark:bg-amber-950/70 px-1.5 py-0.5 rounded-none">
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
            className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 dark:text-zinc-400 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-stone-200 dark:hover:bg-zinc-800 px-2 py-0.5 rounded-none transition-colors cursor-pointer"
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
              className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 dark:text-zinc-400 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-stone-200 dark:hover:bg-zinc-800 px-2 py-0.5 rounded-none transition-colors cursor-pointer"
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
