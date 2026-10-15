import React, { useState } from 'react';
import { DocumentMode } from '../types';
import { CanvasTheme } from './Header';
import {
  X,
  Eye,
  Layers,
  Feather,
  Palette,
  Check,
  FileCode,
  Download,
  RotateCcw,
  Cpu,
  Sparkles,
  Sliders,
  Keyboard,
  Globe,
} from 'lucide-react';

interface OptionsMenuModalProps {
  isOpen: boolean;
  onClose: () => void;
  // View Settings
  showAllCards: boolean;
  onToggleShowAllCards: (showAll: boolean) => void;
  zenMode: boolean;
  onToggleZenMode: () => void;
  canvasTheme: CanvasTheme;
  onChangeCanvasTheme: (theme: CanvasTheme) => void;
  documentMode: DocumentMode;
  onToggleMode: (mode: DocumentMode) => void;
  // Document Tools
  onOpenInspectSlice: (scope?: 'active' | 'all') => void;
  onOpenRawMdModal: () => void;
  onExportMarkdown: () => void;
  onResetSample: () => void;
}

export const OptionsMenuModal: React.FC<OptionsMenuModalProps> = ({
  isOpen,
  onClose,
  showAllCards,
  onToggleShowAllCards,
  zenMode,
  onToggleZenMode,
  canvasTheme,
  onChangeCanvasTheme,
  documentMode,
  onToggleMode,
  onOpenInspectSlice,
  onOpenRawMdModal,
  onExportMarkdown,
  onResetSample,
}) => {
  const [activeTab, setActiveTab] = useState<'view' | 'tools' | 'shortcuts'>('view');

  if (!isOpen) return null;

  const themes: Array<{
    id: CanvasTheme;
    name: string;
    desc: string;
    previewBg: string;
    badgeBg: string;
    borderColor: string;
  }> = [
    {
      id: 'ocean',
      name: 'Gingko Ocean',
      desc: 'Classic deep blue canvas with luminous white ancestor cards',
      previewBg: 'bg-[#1b74b3]',
      badgeBg: 'bg-sky-400',
      borderColor: 'border-sky-500',
    },
    {
      id: 'paper',
      name: 'Warm Paper',
      desc: 'Tactile cream outliner canvas with subtle warm tones',
      previewBg: 'bg-[#f8f6f0]',
      badgeBg: 'bg-amber-600',
      borderColor: 'border-amber-400',
    },
    {
      id: 'dark',
      name: 'Dark Studio',
      desc: 'Minimal high-contrast dark theme for low-light writing',
      previewBg: 'bg-zinc-950',
      badgeBg: 'bg-zinc-700',
      borderColor: 'border-zinc-700',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl border border-stone-200 dark:border-zinc-800 flex flex-col max-h-[90vh] overflow-hidden select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/80 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm md:text-base font-bold text-stone-900 dark:text-zinc-100">
                Workspace Options & Settings
              </h2>
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                Configure your outliner view, canvas themes, and export tools
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-200/60 dark:hover:bg-zinc-800 rounded-lg transition-colors"
            title="Close Settings (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center gap-1 px-6 pt-3 border-b border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('view')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all ${
              activeTab === 'view'
                ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                : 'border-transparent text-stone-500 dark:text-zinc-400 hover:text-stone-800 dark:hover:text-zinc-200'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Display & View</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tools')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all ${
              activeTab === 'tools'
                ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                : 'border-transparent text-stone-500 dark:text-zinc-400 hover:text-stone-800 dark:hover:text-zinc-200'
            }`}
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>Document & Tools</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('shortcuts')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all ${
              activeTab === 'shortcuts'
                ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                : 'border-transparent text-stone-500 dark:text-zinc-400 hover:text-stone-800 dark:hover:text-zinc-200'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>Shortcuts</span>
          </button>
        </div>

        {/* Tab Contents */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {activeTab === 'view' && (
            <div className="space-y-5">
              {/* 1. Show All Cards Toggle */}
              <div className="flex items-start justify-between gap-4 p-4 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-800/30">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs md:text-sm font-semibold text-stone-900 dark:text-zinc-100">
                      Show All Cards (Full Tree View)
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-medium ${
                        showAllCards
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-stone-200 text-stone-600 dark:bg-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      {showAllCards ? 'All Cards Visible' : 'Focused Branch Only'}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500 dark:text-zinc-400 leading-relaxed">
                    When enabled, all cards across all branches remain visible simultaneously.
                    The active slice and its entire ancestor path are vibrantly highlighted and aligned.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onToggleShowAllCards(!showAllCards)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    showAllCards ? 'bg-amber-600' : 'bg-stone-300 dark:bg-zinc-700'
                  }`}
                  role="switch"
                  aria-checked={showAllCards}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      showAllCards ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* 2. Zen Mode Toggle */}
              <div className="flex items-start justify-between gap-4 p-4 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-800/30">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs md:text-sm font-semibold text-stone-900 dark:text-zinc-100">
                      Zen Mode (Distraction-Free Outliner)
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-medium ${
                        zenMode
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-stone-200 text-stone-600 dark:bg-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      {zenMode ? 'Zen Active' : 'Metadata Mode'}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500 dark:text-zinc-400 leading-relaxed">
                    Hides status pills, role tags, column headers, and token counters so you can write
                    as if editing on one continuous, seamless canvas of paper.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleZenMode}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    zenMode ? 'bg-amber-600' : 'bg-stone-300 dark:bg-zinc-700'
                  }`}
                  role="switch"
                  aria-checked={zenMode}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      zenMode ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* 3. Canvas Theme Selector */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-stone-800 dark:text-zinc-200 uppercase tracking-wider font-mono">
                  Canvas Theme
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {themes.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChangeCanvasTheme(t.id)}
                      className={`flex flex-col text-left p-3 rounded-xl border transition-all ${
                        canvasTheme === t.id
                          ? 'border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/30 dark:bg-amber-950/20 shadow-xs'
                          : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-white dark:bg-zinc-900'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <div className={`w-6 h-6 rounded-md ${t.previewBg} border border-black/10`} />
                        {canvasTheme === t.id && (
                          <Check className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        )}
                      </div>
                      <span className="text-xs font-bold text-stone-900 dark:text-zinc-100">
                        {t.name}
                      </span>
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 line-clamp-2">
                        {t.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* 4. Document Mode */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-stone-800 dark:text-zinc-200 uppercase tracking-wider font-mono">
                  Document Mode
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => onToggleMode('plain')}
                    className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                      documentMode === 'plain'
                        ? 'border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/40 dark:bg-amber-950/20'
                        : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-white dark:bg-zinc-900'
                    }`}
                  >
                    <Feather className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block">
                        Plain Outliner
                      </span>
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                        Clean hierarchical writing and thought mapping. Ideal for essays, books, and notes.
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleMode('agentic')}
                    className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                      documentMode === 'agentic'
                        ? 'border-purple-500 ring-2 ring-purple-500/20 bg-purple-50/40 dark:bg-purple-950/20'
                        : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-white dark:bg-zinc-900'
                    }`}
                  >
                    <Sparkles className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block">
                        Agentic Architecture
                      </span>
                      <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                        Phase 2 context compiler with atomic roles (Task, Context, Tool, Constraint, Prompt).
                      </span>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'tools' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Inspect Context Slice: Active Card */}
                <button
                  type="button"
                  onClick={() => {
                    onOpenInspectSlice('active');
                    onClose();
                  }}
                  className="flex items-start gap-3 p-3.5 rounded-xl border border-stone-200 dark:border-zinc-800 hover:border-amber-400 bg-white dark:bg-zinc-900 hover:bg-stone-50 dark:hover:bg-zinc-800/60 transition-all text-left"
                >
                  <Cpu className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block">
                      Inspect Card Slice (Branch)
                    </span>
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                      XML and Markdown slice for the active card and its direct ancestors
                    </span>
                  </div>
                </button>

                {/* Inspect Context Slice: Entire Document (Select All) */}
                <button
                  type="button"
                  onClick={() => {
                    onOpenInspectSlice('all');
                    onClose();
                  }}
                  className="flex items-start gap-3 p-3.5 rounded-xl border border-stone-200 dark:border-zinc-800 hover:border-amber-400 bg-white dark:bg-zinc-900 hover:bg-stone-50 dark:hover:bg-zinc-800/60 transition-all text-left"
                >
                  <Globe className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block flex items-center gap-1.5">
                      <span>Entire Document Slice</span>
                      <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300">
                        Select All
                      </span>
                    </span>
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                      Compile complete document hierarchy, all cards, links, and metadata
                    </span>
                  </div>
                </button>

                {/* Raw Markdown */}
                <button
                  type="button"
                  onClick={() => {
                    onOpenRawMdModal();
                    onClose();
                  }}
                  className="flex items-start gap-3 p-3.5 rounded-xl border border-stone-200 dark:border-zinc-800 hover:border-amber-400 bg-white dark:bg-zinc-900 hover:bg-stone-50 dark:hover:bg-zinc-800/60 transition-all text-left"
                >
                  <FileCode className="w-4 h-4 text-stone-600 dark:text-zinc-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block">
                      Import / Raw Markdown
                    </span>
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                      View, edit, or import Markdown text with auto-column mapping
                    </span>
                  </div>
                </button>

                {/* Export Markdown */}
                <button
                  type="button"
                  onClick={() => {
                    onExportMarkdown();
                    onClose();
                  }}
                  className="flex items-start gap-3 p-3.5 rounded-xl border border-stone-200 dark:border-zinc-800 hover:border-amber-400 bg-white dark:bg-zinc-900 hover:bg-stone-50 dark:hover:bg-zinc-800/60 transition-all text-left"
                >
                  <Download className="w-4 h-4 text-stone-600 dark:text-zinc-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 block">
                      Export Document (.md)
                    </span>
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 block">
                      Download full structured Markdown file
                    </span>
                  </div>
                </button>

                {/* Reset to Sample */}
                <button
                  type="button"
                  onClick={() => {
                    if (confirm('Reset document to sample blueprint? All changes will be replaced.')) {
                      onResetSample();
                      onClose();
                    }
                  }}
                  className="flex items-start gap-3 p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 hover:border-rose-400 bg-rose-50/30 dark:bg-rose-950/20 hover:bg-rose-50/60 transition-all text-left"
                >
                  <RotateCcw className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-xs font-bold text-rose-900 dark:text-rose-300 block">
                      Reset to Sample
                    </span>
                    <span className="text-[11px] text-rose-700/80 dark:text-rose-400/80 mt-0.5 block">
                      Reload initial Sakuban architecture blueprint
                    </span>
                  </div>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'shortcuts' && (
            <div className="space-y-3">
              <div className="divide-y divide-stone-100 dark:divide-zinc-800 text-xs">
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Navigate siblings</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    ↑ / ↓
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Focus parent (Col N-1)</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    ←
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Focus child (Col N+1)</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    →
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Edit active card inline</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Enter
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Add sibling card below</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Mod + Enter
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Add child card in Col N+1</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Mod + →
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Delete active card</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Delete / Mod + Backspace
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Commit edits</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Mod + Enter / Blur
                  </kbd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-stone-700 dark:text-zinc-300 font-medium">Insert card link</span>
                  <kbd className="font-mono bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-2 py-0.5 rounded text-[11px]">
                    Type [[
                  </kbd>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3 border-t border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900/90 text-xs text-stone-500 shrink-0">
          <span>Press <kbd className="px-1.5 py-0.5 bg-stone-200 dark:bg-zinc-800 rounded font-mono">Esc</kbd> to close</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold rounded-lg transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
