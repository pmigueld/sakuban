import React, { useState } from 'react';
import { CardNode, CardRole, AgentProviderAdapter, AgentDecompositionResult } from '../types';
import { compileCardContextSlice } from '../lib/contextCompiler';
import { X, Sparkles, Check, Cpu, Loader2, Plus, Trash2, ArrowRight } from 'lucide-react';

interface DecomposeModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  onApplySubCards: (subCards: Array<{ title: string; body: string; role: CardRole }>) => void;
}

const DEFAULT_PROVIDERS: AgentProviderAdapter[] = [
  {
    id: 'vercel-ai-claude',
    name: 'Vercel AI SDK (Claude 3.5 Sonnet)',
    description: 'Autonomous decomposition using tool calling and deterministic markdown constraints',
    decomposeCard: async (xml: string, card: CardNode) => {
      // Deterministic decomposition logic based on target card content
      await new Promise((r) => setTimeout(r, 700)); // Simulated realistic latency
      return [
        {
          title: `${card.title} — Interface & Types`,
          body: `Define strict TypeScript types, schema invariants, and runtime validator for ${card.title}.\nReference: [[#${card.id}|Parent Card]].`,
          role: 'spec' as CardRole,
        },
        {
          title: `${card.title} — Implementation Engine`,
          body: `Core execution logic and edge-case handling for ${card.title}.\nEnsure zero dead clicks and WCAG AA contrast compliance.`,
          role: 'task' as CardRole,
        },
        {
          title: `${card.title} — Invariants & Constraints`,
          body: `Verification tests and memory budget bounds. Must not exceed 15% sticky viewport cap on mobile screens.`,
          role: 'constraint' as CardRole,
        },
      ];
    },
  },
  {
    id: 'google-genai-gemini',
    name: 'Google GenAI SDK (Gemini 2.5 Flash)',
    description: 'High-speed reasoning adapter with deterministic JSON output schema',
    decomposeCard: async (xml: string, card: CardNode) => {
      await new Promise((r) => setTimeout(r, 650));
      return [
        {
          title: `Step 1: Ingest & Normalize [${card.title}]`,
          body: `Parse incoming data slice deterministically.\nRefers to [[#${card.id}]].`,
          role: 'task' as CardRole,
        },
        {
          title: `Step 2: State Transitions & Events`,
          body: `Map interaction states using XState v5 actors and guards.`,
          role: 'spec' as CardRole,
        },
      ];
    },
  },
];

export const DecomposeModal: React.FC<DecomposeModalProps> = ({
  isOpen,
  onClose,
  targetCard,
  allCards,
  onApplySubCards,
}) => {
  const [selectedProviderId, setSelectedProviderId] = useState<string>('vercel-ai-claude');
  const [customPrompt, setCustomPrompt] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedCards, setGeneratedCards] = useState<AgentDecompositionResult[]>([]);

  // Compile context slice for inspection
  const sliceResult = React.useMemo(() => {
    return compileCardContextSlice(targetCard.id, allCards);
  }, [targetCard.id, allCards]);

  if (!isOpen) return null;

  const handleDecompose = async () => {
    const provider = DEFAULT_PROVIDERS.find((p) => p.id === selectedProviderId) || DEFAULT_PROVIDERS[0];
    setIsGenerating(true);
    try {
      const xml = sliceResult?.xmlSlice || '';
      const results = await provider.decomposeCard(xml, targetCard);
      setGeneratedCards(results);
    } catch (e) {
      console.error('Decomposition failed:', e);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleApply = () => {
    if (generatedCards.length > 0) {
      onApplySubCards(generatedCards);
      onClose();
    }
  };

  const updateGeneratedCard = (
    index: number,
    field: 'title' | 'body' | 'role',
    value: string
  ) => {
    const updated = [...generatedCards];
    updated[index] = { ...updated[index], [field]: value };
    setGeneratedCards(updated);
  };

  const removeGeneratedCard = (index: number) => {
    setGeneratedCards(generatedCards.filter((_, i) => i !== index));
  };

  const addManualCard = () => {
    setGeneratedCards([
      ...generatedCards,
      {
        title: `Sub-task ${generatedCards.length + 1}`,
        body: '',
        role: 'task',
      },
    ]);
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
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-horizontal-scroll">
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
                  onClick={() => setSelectedProviderId(prov.id)}
                  className={`text-left p-3 rounded-xl border transition-all ${
                    selectedProviderId === prov.id
                      ? 'border-purple-500 bg-purple-50/50 dark:bg-purple-950/30 ring-1 ring-purple-500/50'
                      : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-stone-50/50 dark:bg-zinc-900/40'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-semibold text-stone-900 dark:text-zinc-100">
                      {prov.name}
                    </span>
                    {selectedProviderId === prov.id && (
                      <Check className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                    )}
                  </div>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400 leading-snug">
                    {prov.description}
                  </p>
                </button>
              ))}
            </div>
          </div>

          {/* Context Slice Token Payload Preview */}
          <div className="p-3 rounded-xl bg-stone-100 dark:bg-zinc-950/80 border border-stone-200 dark:border-zinc-800 text-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-semibold text-stone-700 dark:text-zinc-300 flex items-center gap-1.5">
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
                onClick={handleDecompose}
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
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
                  Decomposed Child Sub-Cards ({generatedCards.length})
                </span>
                <button
                  type="button"
                  onClick={addManualCard}
                  className="inline-flex items-center gap-1 text-[11px] text-purple-600 dark:text-purple-400 font-medium hover:underline"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Sub-Card</span>
                </button>
              </div>

              <div className="space-y-2.5">
                {generatedCards.map((c, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950/40 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <select
                        value={c.role}
                        onChange={(e) => updateGeneratedCard(idx, 'role', e.target.value)}
                        className="px-2 py-1 text-[10px] font-mono font-semibold uppercase bg-white dark:bg-zinc-900 border border-stone-300 dark:border-zinc-700 rounded-md"
                      >
                        <option value="task">task</option>
                        <option value="spec">spec</option>
                        <option value="constraint">constraint</option>
                        <option value="context">context</option>
                      </select>

                      <input
                        type="text"
                        value={c.title}
                        onChange={(e) => updateGeneratedCard(idx, 'title', e.target.value)}
                        className="flex-1 px-2 py-1 text-xs font-semibold text-stone-900 dark:text-zinc-100 bg-white dark:bg-zinc-900 border border-stone-300 dark:border-zinc-700 rounded-md"
                        placeholder="Sub-card Title..."
                      />

                      <button
                        type="button"
                        onClick={() => removeGeneratedCard(idx)}
                        className="p-1 text-stone-400 hover:text-rose-600 transition-colors"
                        title="Remove"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <textarea
                      value={c.body}
                      onChange={(e) => updateGeneratedCard(idx, 'body', e.target.value)}
                      rows={2}
                      className="w-full px-2 py-1.5 text-xs font-mono text-stone-800 dark:text-zinc-200 bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 rounded-md focus:outline-none focus:ring-1 focus:ring-purple-500"
                      placeholder="Markdown specification body..."
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-zinc-950 border-t border-stone-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors"
          >
            Cancel
          </button>

          <div className="flex items-center gap-2">
            {generatedCards.length > 0 && (
              <button
                type="button"
                onClick={handleDecompose}
                disabled={isGenerating}
                className="px-3 py-2 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-200 dark:hover:bg-zinc-800 rounded-lg transition-colors"
              >
                Regenerate
              </button>
            )}

            <button
              type="button"
              onClick={handleApply}
              disabled={generatedCards.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-40 text-white text-xs font-semibold rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Apply {generatedCards.length} Children to Column N+1</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
