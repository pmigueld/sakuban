import React from 'react';
import { CardNode, ActiveHighlightStyle, DocumentMode, DOC_ROOT_ID } from '../../../types';
import { HIGHLIGHT_STYLES } from '../card/highlightStyles';
import { getActiveLineage } from '../../../machines/workspaceMachine';
import { calculateBranchTokens } from '../../../lib/contextCompiler';
import { ChevronRight, Cpu, Layers } from 'lucide-react';

export interface AncestorBreadcrumbProps {
  activeCardId: string;
  documentTitle?: string;
  documentMode?: DocumentMode;
  readOnly?: boolean;
  cards: Record<string, CardNode>;
  onSelectCard: (id: string) => void;
  activeHighlightStyle?: ActiveHighlightStyle;
}

export const AncestorBreadcrumb: React.FC<AncestorBreadcrumbProps> = ({
  activeCardId,
  documentTitle = 'Document',
  documentMode = 'plain',
  readOnly = false,
  cards,
  onSelectCard,
  activeHighlightStyle = 'blue',
}) => {
  const isPlainMode = documentMode === 'plain';

  const activeLineage = React.useMemo(() => {
    return getActiveLineage(activeCardId, cards);
  }, [activeCardId, cards]);

  const branchTokens = React.useMemo(() => {
    return calculateBranchTokens(activeCardId, cards);
  }, [activeCardId, cards]);

  if (readOnly) {
    return null;
  }

  const lineageNodes = activeLineage.map((id) => cards[id]).filter(Boolean);
  const isDocRootActive = activeCardId === DOC_ROOT_ID || lineageNodes.length === 0;
  const highlightBreadcrumbClass = (HIGHLIGHT_STYLES[activeHighlightStyle] || HIGHLIGHT_STYLES.blue)
    .breadcrumbActive;

  return (
    <div className="ancestor-breadcrumb skeuo-breadcrumb-bar flex items-center justify-between px-4 py-1.5 bg-stone-200/80 dark:bg-zinc-900 border-b border-stone-300/80 dark:border-zinc-800 text-xs overflow-x-auto whitespace-nowrap select-none custom-horizontal-scroll">
      {/* Breadcrumb Path */}
      <div className="flex items-center gap-1 min-w-0">
        <Layers className="w-3.5 h-3.5 text-stone-500 dark:text-zinc-400 shrink-0 mr-1" />

        {/* Root Card (Document Root) */}
        <button
          type="button"
          onClick={() => onSelectCard(DOC_ROOT_ID)}
          className={`truncate max-w-[160px] md:max-w-[240px] px-2 py-0.5 rounded-[4px] text-left transition-all cursor-pointer ${
            isDocRootActive
              ? `${highlightBreadcrumbClass} skeuo-btn`
              : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200 hover:bg-stone-300/60 dark:hover:bg-zinc-800'
          }`}
          title={`Document Root: ${documentTitle} (Select entire document)`}
        >
          {isPlainMode ? (
            <span>{documentTitle}</span>
          ) : (
            <>
              <span className="font-mono text-[10px] opacity-60 mr-1">DOC.</span>
              <span>{documentTitle}</span>
            </>
          )}
        </button>

        {lineageNodes.map((node, index) => {
          const isLast = index === lineageNodes.length - 1;
          return (
            <React.Fragment key={node.id}>
              <ChevronRight className="w-3 h-3 text-stone-400 dark:text-zinc-600 shrink-0" />
              <button
                type="button"
                onClick={() => onSelectCard(node.id)}
                className={`truncate max-w-[150px] md:max-w-[220px] px-2 py-0.5 rounded-[4px] text-left transition-all cursor-pointer ${
                  isLast
                    ? `${highlightBreadcrumbClass} skeuo-btn`
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200 hover:bg-stone-300/60 dark:hover:bg-zinc-800'
                }`}
                title={`Level ${index + 1}: ${node.title} (#${node.id})`}
              >
                {isPlainMode ? (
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

      {/* Cumulative Branch Token Estimate (shown in Agentic Architecture mode) */}
      {!isPlainMode && (
        <div className="flex items-center gap-3 shrink-0 ml-4 font-mono text-[11px] text-stone-600 dark:text-zinc-400">
          <div
            className="skeuo-recessed flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] bg-stone-100/90 dark:bg-zinc-800/80 border border-stone-300/70 dark:border-zinc-700/70 tabular-nums"
            title={
              isDocRootActive
                ? 'Cumulative token estimate for entire document'
                : 'Cumulative token estimate for active lineage branch (Root -> Active Card)'
            }
          >
            <Cpu className="w-3 h-3 text-amber-600 dark:text-amber-400" />
            <span>{isDocRootActive ? 'Document Context:' : 'Branch Context:'}</span>
            <span className="font-semibold text-stone-900 dark:text-zinc-100">~{branchTokens} tkn</span>
          </div>
          <span className="hidden sm:inline-block text-[10px] text-stone-500 dark:text-zinc-500">
            {isDocRootActive ? 'Root (All Doc)' : `Depth ${lineageNodes.length}`}
          </span>
        </div>
      )}
    </div>
  );
};
