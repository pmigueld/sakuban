import React from 'react';
import { AgentDecompositionResult, CardRole } from '../../types';
import { Plus, Trash2 } from 'lucide-react';

export interface DecomposeSubCardListProps {
  cards: AgentDecompositionResult[];
  onUpdateCard: (index: number, field: 'title' | 'body' | 'role', value: string) => void;
  onRemoveCard: (index: number) => void;
  onAddManualCard: () => void;
}

export const DecomposeSubCardList: React.FC<DecomposeSubCardListProps> = ({
  cards,
  onUpdateCard,
  onRemoveCard,
  onAddManualCard,
}) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
          Decomposed Child Sub-Cards ({cards.length})
        </span>
        <button
          type="button"
          onClick={onAddManualCard}
          className="inline-flex items-center gap-1 text-[11px] text-purple-600 dark:text-purple-400 font-medium hover:underline cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>Add Sub-Card</span>
        </button>
      </div>

      <div className="space-y-2.5">
        {cards.map((c, idx) => (
          <div
            key={idx}
            className="p-3 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950/40 space-y-2"
          >
            <div className="flex items-center gap-2">
              <select
                value={c.role}
                onChange={(e) => onUpdateCard(idx, 'role', e.target.value)}
                className="px-2 py-1 text-[10px] font-mono font-semibold uppercase bg-white dark:bg-zinc-900 border border-stone-300 dark:border-zinc-700 rounded-md cursor-pointer"
              >
                <option value="task">task</option>
                <option value="spec">spec</option>
                <option value="constraint">constraint</option>
                <option value="context">context</option>
              </select>

              <input
                type="text"
                value={c.title}
                onChange={(e) => onUpdateCard(idx, 'title', e.target.value)}
                className="flex-1 px-2 py-1 text-xs font-semibold text-stone-900 dark:text-zinc-100 bg-white dark:bg-zinc-900 border border-stone-300 dark:border-zinc-700 rounded-md"
                placeholder="Sub-card Title..."
              />

              <button
                type="button"
                onClick={() => onRemoveCard(idx)}
                className="p-1 text-stone-400 hover:text-rose-600 transition-colors cursor-pointer"
                title="Remove"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <textarea
              value={c.body}
              onChange={(e) => onUpdateCard(idx, 'body', e.target.value)}
              rows={2}
              className="w-full px-2 py-1.5 text-xs font-mono text-stone-800 dark:text-zinc-200 bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 rounded-md focus:outline-none focus:ring-1 focus:ring-purple-500"
              placeholder="Markdown specification body..."
            />
          </div>
        ))}
      </div>
    </div>
  );
};
