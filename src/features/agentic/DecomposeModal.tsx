import React, { useMemo } from 'react';
import { useMachine } from '@xstate/react';
import { CardNode, CardRole } from '../../types';
import { compileCardContextSlice } from '../../lib/contextCompiler';
import { decomposeMachine, DEFAULT_PROVIDERS } from './decomposeMachine';
import { DecomposeSubCardList } from './DecomposeSubCardList';
import { X, Sparkles, Check, Cpu, Loader2, ArrowRight, AlertCircle } from 'lucide-react';

export interface DecomposeModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  onApplySubCards: (subCards: Array<{ title: string; body: string; role: CardRole }>) => void;
}

export const DecomposeModal: React.FC<DecomposeModalProps> = ({
  isOpen,
  onClose,
  targetCard,
  allCards,
  onApplySubCards,
}) => {
  const [state, send] = useMachine(decomposeMachine, {
    input: { targetCard, allCards },
  });

  const { selectedProviderId, customPrompt, generatedCards, error } = state.context;
  const isGenerating = state.matches('generating');

  const sliceResult = useMemo(() => {
    return compileCardContextSlice(targetCard.id, allCards);
  }, [targetCard.id, allCards]);

  if (!isOpen) return null;

  const handleApply = () => {
    if (generatedCards.length > 0) {
      onApplySubCards(generatedCards);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/40 dark:bg-black/70 backdrop-blur-2xs animate-in fade-in duration-150">
      <div className="w-full max-w-3xl bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl border border-stone-200 dark:border-zinc-800 flex flex-col max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950/40">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-purple-100 dark:bg-purple-950/80 text-purple-700 dark:text-purple-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-stone-900 dark:text-zinc-100">
                  Agentic Card Decomposer
                </h3>
                <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-400 font-semibold">
                  Phase 2 Scaffolding
                </span>
              </div>
              <p className="text-xs text-stone-500 dark:text-zinc-400 truncate max-w-md">
                Decomposing slice: <span className="font-semibold text-stone-700 dark:text-zinc-300">"{targetCard.title}"</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-horizontal-scroll">
          {error && (
            <div className="flex items-center gap-2 p-3 text-xs rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Provider Selector */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 dark:text-zinc-300 mb-1.5">
              Provider-Agnostic Agent Adapter (Vercel AI SDK Compatible)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {DEFAULT_PROVIDERS.map((prov) => (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => send({ type: 'SET_PROVIDER', providerId: prov.id })}
                  className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                    selectedProviderId === prov.id
                      ? 'border-purple-500 bg-purple-50/50 dark:bg-purple-950/30 ring-1 ring-purple-500/50'
                      : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-stone-50/50 dark:bg-zinc-900/40'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold text-stone-900 dark:text-zinc-100">
                      {prov.name}
                    </span>
                    {selectedProviderId === prov.id && (
                      <span className="w-4 h-4 rounded-full bg-purple-600 text-white flex items-center justify-center text-[10px]">
                        <Check className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400 line-clamp-2">
                    {prov.description}
                  </p>
                </button>
              ))}
            </div>
          </div>

          {/* Custom Guidance Prompt */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 dark:text-zinc-300 mb-1.5">
              Steering Guidance (Optional)
            </label>
            <input
              type="text"
              value={customPrompt}
              onChange={(e) => send({ type: 'SET_PROMPT', prompt: e.target.value })}
              placeholder="e.g. Focus on offline syncing, edge-case failure modes, or unit tests..."
              className="w-full px-3 py-2 text-xs rounded-xl bg-stone-50 dark:bg-zinc-950/50 border border-stone-200 dark:border-zinc-800 focus:outline-none focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 text-stone-900 dark:text-zinc-100"
            />
          </div>

          {/* Context Slice Diagnostic */}
          <div className="p-3 rounded-xl bg-stone-100/70 dark:bg-zinc-950/60 border border-stone-200/80 dark:border-zinc-800 space-y-1">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-700 dark:text-zinc-300">
                <Cpu className="w-3.5 h-3.5 text-amber-500" />
                <span>Deterministic Context Payload</span>
              </span>
              <span className="font-mono text-[10px] text-stone-500 dark:text-zinc-400 tabular-nums">
                ~{sliceResult?.tokenEstimate || 0} tokens · {sliceResult?.ancestorChain.length || 0} ancestors
              </span>
            </div>
            <p className="text-[11px] text-stone-500 dark:text-zinc-400">
              Downstream models receive only the pure ancestor lineage and explicit <code className="text-amber-700 dark:text-amber-400 font-mono">[[#links]]</code>, guaranteeing deterministic prompt boundaries with no sibling drift.
            </p>
          </div>

          {/* Decomposition Action Button */}
          {generatedCards.length === 0 && (
            <div className="text-center py-4">
              <button
                type="button"
                onClick={() => send({ type: 'START_DECOMPOSE' })}
                disabled={isGenerating}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold rounded-xl shadow-md transition-all cursor-pointer disabled:opacity-50"
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Decomposing Execution Slice...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Run Decompose Protocol</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Generated Cards Review */}
          {generatedCards.length > 0 && (
            <DecomposeSubCardList
              cards={generatedCards}
              onUpdateCard={(index, field, value) =>
                send({ type: 'UPDATE_SUBCARD', index, field, value })
              }
              onRemoveCard={(index) => send({ type: 'REMOVE_SUBCARD', index })}
              onAddManualCard={() => send({ type: 'ADD_MANUAL_SUBCARD' })}
            />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-zinc-950 border-t border-stone-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
          >
            Cancel
          </button>

          <div className="flex items-center gap-2">
            {generatedCards.length > 0 && (
              <button
                type="button"
                onClick={() => send({ type: 'START_DECOMPOSE' })}
                disabled={isGenerating}
                className="px-3 py-2 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-200 dark:hover:bg-zinc-800 rounded-lg transition-colors cursor-pointer"
              >
                {isGenerating ? 'Regenerating...' : 'Re-run'}
              </button>
            )}

            <button
              type="button"
              onClick={handleApply}
              disabled={generatedCards.length === 0 || isGenerating}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-40 text-white text-xs font-semibold rounded-lg shadow-sm transition-all cursor-pointer"
            >
              <span>Apply {generatedCards.length} Sub-Cards</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
