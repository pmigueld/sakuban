import React from 'react';
import { CardNode, ActiveHighlightStyle } from '../../../types';
import { HIGHLIGHT_STYLES } from '../card/highlightStyles';
import { getActiveLineage } from '../../../machines/workspaceMachine';
import { calculateBranchTokens } from '../../../lib/contextCompiler';
import { ChevronRight, Cpu, Layers, Globe } from 'lucide-react';

export interface AncestorBreadcrumbProps {
  activeCardId: string;
  cards: Record<string, CardNode>;
  onSelectCard: (id: string) => void;
  onOpenInspectSlice?: (scope?: 'active' | 'all') => void;
  zenMode?: boolean;
  activeHighlightStyle?: ActiveHighlightStyle;
}

export const AncestorBreadcrumb: React.FC<AncestorBreadcrumbProps> = ({
  activeCardId,
  cards,
  onSelectCard,
  onOpenInspectSlice,
  zenMode = true,
  activeHighlightStyle = 'blue',
}) => {
  const activeLineage = React.useMemo(() => {
    return getActiveLineage(activeCardId, cards);
  }, [activeCardId, cards]);

  const branchTokens = React.useMemo(() => {
    return calculateBranchTokens(activeCardId, cards);
  }, [activeCardId, cards]);

  const lineageNodes = activeLineage.map((id) => cards[id]).filter(Boolean);

  return (
    <div className="ancestor-breadcrumb flex items-center justify-between px-4 py-1.5 bg-stone-200/70 dark:bg-zinc-900 border-b border-stone-200 dark:border-zinc-800 text-xs overflow-x-auto whitespace-nowrap select-none custom-horizontal-scroll">
      {/* Breadcrumb Path */}
      <div className="flex items-center gap-1 min-w-0">
        <Layers className="w-3.5 h-3.5 text-stone-500 dark:text-zinc-400 shrink-0 mr-1" />
        {onOpenInspectSlice && (
          <>
            <button
              type="button"
              onClick={() => onOpenInspectSlice('all')}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-stone-600 dark:text-zinc-400 hover:text-amber-800 dark:hover:text-amber-300 hover:bg-amber-100/70 dark:hover:bg-amber-950/60 transition-colors font-medium text-[11px] cursor-pointer"
              title="Inspect context slice for the entire document (Select All)"
            >
              <Globe className="w-3 h-3 text-amber-600 dark:text-amber-400" />
              <span>All Doc</span>
            </button>
            {lineageNodes.length > 0 && (
              <ChevronRight className="w-3 h-3 text-stone-400 dark:text-zinc-600 shrink-0" />
            )}
          </>
        )}
        {lineageNodes.map((node, index) => {
          const isLast = index === lineageNodes.length - 1;
          return (
            <React.Fragment key={node.id}>
              {index > 0 && (
                <ChevronRight className="w-3 h-3 text-stone-400 dark:text-zinc-600 shrink-0" />
              )}
              <button
                type="button"
                onClick={() => onSelectCard(node.id)}
                className={`truncate max-w-[150px] md:max-w-[220px] px-1.5 py-0.5 rounded text-left transition-colors cursor-pointer ${
                  isLast
                    ? (HIGHLIGHT_STYLES[activeHighlightStyle] || HIGHLIGHT_STYLES.blue).breadcrumbActive
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200 hover:bg-stone-300/50 dark:hover:bg-zinc-800'
                }`}
                title={`Level ${index + 1}: ${node.title} (#${node.id})`}
              >
                {zenMode ? (
                  <span>{node.title}</span>
                ) : (
                  <>
                    <span className="font-mono text-[10px] opacity-60 mr-1">{index + 1}.</span>
                    <span>{node.title}</span>
                  </>
                )}
              </button>
            </React.Fragment>
          );
        })}
      </div>

      {/* Cumulative Branch Token Estimate (only in Metadata mode) */}
      {!zenMode && (
        <div className="flex items-center gap-3 shrink-0 ml-4 font-mono text-[11px] text-stone-600 dark:text-zinc-400">
          <div
            className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-stone-100 dark:bg-zinc-800/80 border border-stone-300/60 dark:border-zinc-700/60 tabular-nums"
            title="Cumulative token estimate for active lineage branch (Root -> Active Card)"
          >
            <Cpu className="w-3 h-3 text-amber-600 dark:text-amber-400" />
            <span>Branch Context:</span>
            <span className="font-semibold text-stone-900 dark:text-zinc-100">~{branchTokens} tkn</span>
          </div>
          <span className="hidden sm:inline-block text-[10px] text-stone-400 dark:text-zinc-500">
            Depth {lineageNodes.length}
          </span>
        </div>
      )}
    </div>
  );
};
