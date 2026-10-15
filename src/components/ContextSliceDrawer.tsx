import React, { useState, useEffect, useMemo } from 'react';
import { DocumentState } from '../types';
import { compileCardContextSlice, compileFullDocumentContextSlice } from '../lib/contextCompiler';
import { treeToMarkdown } from '../lib/markdownEngine';
import {
  X,
  Copy,
  Check,
  FileCode,
  FileText,
  Layers,
  Sparkles,
  Link as LinkIcon,
  Cpu,
  Globe,
  Target,
  CheckSquare,
} from 'lucide-react';

export type ContextSliceScope = 'active' | 'all';

interface ContextSliceDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeCardId: string;
  doc: DocumentState;
  initialTab?: 'xml' | 'markdown' | 'raw';
  initialScope?: ContextSliceScope;
  onTabChange?: (tab: 'xml' | 'markdown' | 'raw') => void;
  onScopeChange?: (scope: ContextSliceScope) => void;
  onSelectCard?: (cardId: string) => void;
}

export const ContextSliceDrawer: React.FC<ContextSliceDrawerProps> = ({
  isOpen,
  onClose,
  activeCardId,
  doc,
  initialTab = 'xml',
  initialScope = 'active',
  onTabChange,
  onScopeChange,
  onSelectCard,
}) => {
  const [activeTab, setActiveTab] = useState<'xml' | 'markdown' | 'raw'>(initialTab);
  const [sliceScope, setSliceScope] = useState<ContextSliceScope>(initialScope);
  const [copied, setCopied] = useState(false);

  // Synchronize tab prop if changed
  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Synchronize scope prop if changed
  useEffect(() => {
    if (initialScope) {
      setSliceScope(initialScope);
    }
  }, [initialScope]);

  const handleTabSelect = (tab: 'xml' | 'markdown' | 'raw') => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  const handleScopeSelect = (scope: ContextSliceScope) => {
    setSliceScope(scope);
    onScopeChange?.(scope);
  };

  // 1. Single card context slice (focused branch)
  const cardSlice = useMemo(() => {
    return compileCardContextSlice(activeCardId, doc.cards);
  }, [activeCardId, doc.cards]);

  // 2. Full document context slice (select all)
  const fullDocSlice = useMemo(() => {
    return compileFullDocumentContextSlice(doc);
  }, [doc]);

  // 3. Raw Document Markdown
  const rawDocumentMarkdown = useMemo(() => {
    return treeToMarkdown(doc);
  }, [doc]);

  // Handle global shortcuts when drawer is open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Escape to close
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      // Mod+A (Cmd+A or Ctrl+A) to Select All (Entire Document)
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        const target = e.target as HTMLElement;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
          return; // Let standard text selection happen inside inputs
        }
        e.preventDefault();
        handleScopeSelect('all');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const totalCardsCount = Object.keys(doc.cards).length;

  const getActiveContent = (): string => {
    if (sliceScope === 'all') {
      if (activeTab === 'xml') return fullDocSlice.xmlSlice;
      if (activeTab === 'markdown') return fullDocSlice.markdownSlice;
      return rawDocumentMarkdown;
    }

    if (activeTab === 'xml') {
      return cardSlice?.xmlSlice || '';
    }
    if (activeTab === 'markdown') {
      return cardSlice?.markdownSlice || '';
    }
    return rawDocumentMarkdown;
  };

  const currentContent = getActiveContent();
  const currentTokens = Math.ceil(currentContent.length / 4);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(currentContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy content:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden flex justify-end bg-stone-900/30 dark:bg-black/60 backdrop-blur-2xs transition-all">
      <div className="w-full max-w-2xl bg-white dark:bg-zinc-900 h-full shadow-2xl flex flex-col border-l border-stone-200 dark:border-zinc-800 animate-in slide-in-from-right duration-200">
        {/* Drawer Header */}
        <div className="flex flex-col gap-2.5 px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950/50">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-400">
                <Cpu className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-stone-900 dark:text-zinc-100 flex items-center gap-2">
                  <span>Context Slice Compiler</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-100/70 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">
                    Deterministic
                  </span>
                </h2>
                <p className="text-[11px] text-stone-500 dark:text-zinc-400 truncate max-w-sm">
                  {sliceScope === 'all' ? (
                    <span>
                      Target: <span className="font-semibold text-stone-800 dark:text-zinc-200">Entire Document</span> ({totalCardsCount} cards)
                    </span>
                  ) : (
                    <span>
                      Target: <span className="font-semibold text-stone-700 dark:text-zinc-300">{cardSlice?.targetCard.title}</span> (`#{cardSlice?.cardId}`)
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                  copied
                    ? 'bg-emerald-600 text-white'
                    : 'bg-stone-900 hover:bg-stone-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-900 shadow-xs'
                }`}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied Slice' : 'Copy Content'}</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-md text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                title="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Scope Selector: Active Card vs Entire Document (Select All) */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-stone-200/60 dark:border-zinc-800/60">
            <div className="flex items-center bg-stone-200/70 dark:bg-zinc-800 p-0.5 rounded-lg text-xs font-medium">
              <button
                type="button"
                onClick={() => handleScopeSelect('active')}
                className={`px-3 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                  sliceScope === 'active'
                    ? 'bg-white dark:bg-zinc-900 text-stone-900 dark:text-zinc-100 shadow-2xs font-semibold'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                }`}
                title="Compile context slice strictly for the active card and its direct ancestors"
              >
                <Target className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Active Card</span>
              </button>

              <button
                type="button"
                onClick={() => handleScopeSelect('all')}
                className={`px-3 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                  sliceScope === 'all'
                    ? 'bg-amber-600 text-white shadow-2xs font-semibold'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                }`}
                title="Select All: Compile context slice for the entire document (all cards and hierarchy)"
              >
                <Globe className="w-3.5 h-3.5" />
                <span>Entire Document (Select All)</span>
                <span className="text-[10px] font-mono opacity-90 bg-black/20 dark:bg-white/20 px-1 py-0.2 rounded">
                  {totalCardsCount}
                </span>
              </button>
            </div>

            {/* Quick action button */}
            {sliceScope === 'active' ? (
              <button
                type="button"
                onClick={() => handleScopeSelect('all')}
                className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 px-2 py-0.5 rounded transition-colors cursor-pointer"
                title="Switch to Entire Document slice (Ctrl+A)"
              >
                <CheckSquare className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                <span>Select All (Whole Doc)</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleScopeSelect('active')}
                className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200 hover:bg-stone-200/50 dark:hover:bg-zinc-800 px-2 py-0.5 rounded transition-colors cursor-pointer"
                title="Switch back to active card slice"
              >
                <Target className="w-3 h-3 text-stone-500" />
                <span>Focus Active Card</span>
              </button>
            )}
          </div>
        </div>

        {/* Slice Anatomy Summary Strip */}
        <div className="grid grid-cols-3 gap-2 px-5 py-2.5 bg-stone-100/70 dark:bg-zinc-900/80 border-b border-stone-200 dark:border-zinc-800 text-xs text-stone-600 dark:text-zinc-400">
          {sliceScope === 'all' ? (
            <>
              <div className="flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-amber-500" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Document Scope</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {fullDocSlice.totalCards} cards ({fullDocSlice.rootCards.length} roots)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <LinkIcon className="w-3.5 h-3.5 text-amber-500" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Document References</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {fullDocSlice.explicitLinks.length} resolved cards
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5 text-emerald-500" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Full Token Footprint</span>
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    ~{currentTokens} tokens
                  </span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-stone-400" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Ancestors</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {cardSlice?.ancestorChain.length || 0} parent nodes
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <LinkIcon className="w-3.5 h-3.5 text-amber-500" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Explicit References</span>
                  <span className="font-semibold text-stone-800 dark:text-zinc-200">
                    {cardSlice?.explicitLinks.length || 0} resolved cards
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5 text-emerald-500" />
                <div>
                  <span className="text-[10px] block text-stone-400 dark:text-zinc-500">Branch Token Footprint</span>
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    ~{currentTokens} tokens
                  </span>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center justify-between px-5 pt-2 border-b border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950/40">
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => handleTabSelect('xml')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'xml'
                  ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                  : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <FileCode className="w-3.5 h-3.5" />
              <span>{sliceScope === 'all' ? 'Full Agent XML' : 'Agent XML Slice'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleTabSelect('markdown')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'markdown'
                  ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                  : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{sliceScope === 'all' ? 'Full Markdown Slice' : 'Markdown Slice'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleTabSelect('raw')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'raw'
                  ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                  : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Raw Document .md</span>
            </button>
          </div>

          <div className="text-[11px] font-mono text-stone-400 dark:text-zinc-500 hidden sm:block">
            {sliceScope === 'all' ? 'Scope: Full Tree' : `Branch: #${activeCardId}`}
          </div>
        </div>

        {/* Code Content View */}
        <div className="flex-1 overflow-auto p-4 bg-stone-900 text-stone-100 font-mono text-xs leading-relaxed custom-horizontal-scroll">
          <pre className="whitespace-pre-wrap select-all font-mono text-[11.5px]">
            {currentContent}
          </pre>
        </div>

        {/* Drawer Footer Status Bar */}
        <div className="flex items-center justify-between px-5 py-2.5 bg-stone-100 dark:bg-zinc-950 border-t border-stone-200 dark:border-zinc-800 text-[11px] text-stone-500 dark:text-zinc-400 font-mono">
          <div className="flex items-center gap-2">
            <span>{currentContent.length} characters</span>
            <span>•</span>
            <span>~{currentTokens} tokens (1 token ≈ 4 chars)</span>
          </div>

          <div className="text-[10px] text-stone-400 dark:text-zinc-500 hidden sm:block">
            {sliceScope === 'all' ? 'Press Esc to close' : 'Press Ctrl+A to select entire document'}
          </div>
        </div>
      </div>
    </div>
  );
};
