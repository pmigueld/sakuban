import React, { useState } from 'react';
import { DocumentMode, ActiveHighlightStyle, CanvasTheme } from '../../types';
import { OptionsMenuModal } from './OptionsMenuModal';
import {
  Cpu,
  CheckCircle2,
  Sliders,
  Feather,
  Eye,
} from 'lucide-react';

export interface HeaderProps {
  documentTitle: string;
  documentMode: DocumentMode;
  zenMode: boolean;
  onToggleZenMode: () => void;
  showAllCards: boolean;
  onToggleShowAllCards: (showAll: boolean) => void;
  canvasTheme: CanvasTheme;
  onChangeCanvasTheme: (theme: CanvasTheme) => void;
  activeHighlightStyle: ActiveHighlightStyle;
  onChangeActiveHighlightStyle: (style: ActiveHighlightStyle) => void;
  onUpdateTitle: (title: string) => void;
  onToggleMode: (mode: DocumentMode) => void;
  onOpenInspectSlice: (scope?: 'active' | 'all') => void;
  onOpenRawMdModal: () => void;
  onExportMarkdown: () => void;
  onResetSample: () => void;
  saveStatus?: 'clean' | 'dirty' | 'saving';
}

export const Header: React.FC<HeaderProps> = ({
  documentTitle,
  documentMode,
  zenMode,
  onToggleZenMode,
  showAllCards,
  onToggleShowAllCards,
  canvasTheme,
  onChangeCanvasTheme,
  activeHighlightStyle,
  onChangeActiveHighlightStyle,
  onUpdateTitle,
  onToggleMode,
  onOpenInspectSlice,
  onOpenRawMdModal,
  onExportMarkdown,
  onResetSample,
  saveStatus = 'clean',
}) => {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [tempTitle, setTempTitle] = useState(documentTitle);
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);

  React.useEffect(() => {
    setTempTitle(documentTitle);
  }, [documentTitle]);

  const handleTitleSubmit = () => {
    if (tempTitle.trim()) {
      onUpdateTitle(tempTitle.trim());
    } else {
      setTempTitle(documentTitle);
    }
    setIsEditingTitle(false);
  };

  const themeNames: Record<CanvasTheme, string> = {
    ocean: 'Ocean',
    paper: 'Paper',
    dark: 'Dark Studio',
    'solarized-dark': 'Solarized Dark',
    'solarized-light': 'Solarized Light',
    system: 'Auto',
  };

  return (
    <>
      <header className="flex items-center justify-between gap-3 px-4 py-2 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xs border-b border-stone-200 dark:border-zinc-800 text-stone-900 dark:text-zinc-100 select-none shrink-0 z-20 transition-colors">
        {/* Brand & Document Title */}
        <div className="flex items-center gap-3 shrink-0 min-w-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-amber-500/10 dark:bg-amber-400/10 border border-amber-500/30 flex items-center justify-center font-bold text-amber-700 dark:text-amber-400 font-mono text-sm shadow-2xs">
              策
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="font-bold tracking-tight text-sm font-sans">Sakuban</span>
                <span className="font-semibold text-xs text-stone-400 dark:text-zinc-500 font-mono">
                  策盤
                </span>
              </div>
            </div>
          </div>

          <span className="text-stone-300 dark:text-zinc-700 hidden sm:inline">|</span>

          {/* Editable Document Title */}
          <div className="min-w-0 max-w-[160px] sm:max-w-[240px] md:max-w-[340px]">
            {isEditingTitle ? (
              <input
                type="text"
                value={tempTitle}
                onChange={(e) => setTempTitle(e.target.value)}
                onBlur={handleTitleSubmit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleTitleSubmit();
                  if (e.key === 'Escape') {
                    setTempTitle(documentTitle);
                    setIsEditingTitle(false);
                  }
                }}
                autoFocus
                className="px-2 py-0.5 text-xs font-semibold bg-stone-100 dark:bg-zinc-800 border border-amber-400 rounded focus:outline-none w-full"
              />
            ) : (
              <button
                type="button"
                onClick={() => setIsEditingTitle(true)}
                className="text-xs font-semibold text-stone-700 dark:text-zinc-300 hover:text-stone-900 dark:hover:text-zinc-100 truncate text-left block w-full hover:underline decoration-stone-300 dark:decoration-zinc-700 cursor-pointer"
                title="Click to rename document"
              >
                {documentTitle}
              </button>
            )}
          </div>

          {/* Autosave Status Indicator */}
          <div className="hidden md:flex items-center gap-1 text-[11px] font-mono text-stone-400 dark:text-zinc-500 ml-1 shrink-0">
            {saveStatus === 'saving' ? (
              <span className="text-amber-500 animate-pulse">saving...</span>
            ) : (
              <span className="inline-flex items-center gap-1 text-stone-400 dark:text-zinc-500">
                <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                <span>saved</span>
              </span>
            )}
          </div>
        </div>

        {/* Clean Right Actions: Mode Pills + Context Slice + Options Menu */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Quick status chips indicating active view modes */}
          <div className="hidden sm:flex items-center gap-1.5">
            {showAllCards && (
              <span
                onClick={() => setIsOptionsOpen(true)}
                className="cursor-pointer inline-flex items-center gap-1 text-[11px] font-medium bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300/70 dark:border-amber-700/60 px-2 py-0.5 rounded-full"
                title="Showing all cards simultaneously. Click to open options."
              >
                <Eye className="w-3 h-3 text-amber-600" />
                <span>All Cards</span>
              </span>
            )}

            {zenMode ? (
              <span
                onClick={() => setIsOptionsOpen(true)}
                className="cursor-pointer inline-flex items-center gap-1 text-[11px] font-medium bg-stone-100 dark:bg-zinc-800 text-stone-700 dark:text-zinc-300 px-2 py-0.5 rounded-full border border-stone-200 dark:border-zinc-700"
                title="Zen Mode Active. Click to open options."
              >
                <Feather className="w-3 h-3 text-stone-500" />
                <span>Zen</span>
              </span>
            ) : (
              <span
                onClick={() => setIsOptionsOpen(true)}
                className="cursor-pointer text-[11px] text-stone-500 px-1.5 py-0.5"
                title="Standard Metadata Mode. Click to open options."
              >
                Metadata
              </span>
            )}

            <span className="text-[11px] font-mono text-stone-400 dark:text-zinc-500 px-1">
              {themeNames[canvasTheme]}
            </span>
          </div>

          {/* Inspect Context Slice Drawer (Primary Outliner Tool) */}
          <button
            type="button"
            onClick={() => onOpenInspectSlice()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-600 text-white text-xs font-semibold rounded-lg shadow-2xs transition-all cursor-pointer whitespace-nowrap"
            title="Inspect Compiled Context Slice (XML & Markdown)"
          >
            <Cpu className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Context Slice</span>
          </button>

          {/* Options / Settings Menu Button */}
          <button
            type="button"
            onClick={() => setIsOptionsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 border border-stone-200 dark:border-zinc-800 transition-colors shadow-2xs cursor-pointer"
            title="Open Workspace Options & Settings"
          >
            <Sliders className="w-3.5 h-3.5 text-stone-600 dark:text-zinc-400" />
            <span className="hidden sm:inline">Options</span>
          </button>
        </div>
      </header>

      {/* Options Menu Modal Dialog */}
      <OptionsMenuModal
        isOpen={isOptionsOpen}
        onClose={() => setIsOptionsOpen(false)}
        showAllCards={showAllCards}
        onToggleShowAllCards={onToggleShowAllCards}
        zenMode={zenMode}
        onToggleZenMode={onToggleZenMode}
        canvasTheme={canvasTheme}
        onChangeCanvasTheme={onChangeCanvasTheme}
        activeHighlightStyle={activeHighlightStyle}
        onChangeActiveHighlightStyle={onChangeActiveHighlightStyle}
        documentMode={documentMode}
        onToggleMode={onToggleMode}
        onOpenInspectSlice={onOpenInspectSlice}
        onOpenRawMdModal={onOpenRawMdModal}
        onExportMarkdown={onExportMarkdown}
        onResetSample={onResetSample}
      />
    </>
  );
};
