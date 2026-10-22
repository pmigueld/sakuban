import React, { useState } from 'react';
import { DocumentMode, ActiveHighlightStyle, CanvasTheme } from '../../types';
import { OptionsMenuModal } from './OptionsMenuModal';
import {
  Cpu,
  CheckCircle2,
  Sliders,
  Feather,
  Sparkles,
  BookOpen,
} from 'lucide-react';

export interface HeaderProps {
  documentTitle: string;
  documentMode: DocumentMode;
  readOnly?: boolean;
  onToggleReadOnly?: () => void;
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
  readOnly = false,
  onToggleReadOnly,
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

  React.useEffect(() => {
    if (readOnly && isEditingTitle) {
      setIsEditingTitle(false);
    }
  }, [readOnly, isEditingTitle]);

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
      <header className="skeuo-header flex items-center justify-between gap-3 px-4 py-2 bg-stone-100/95 dark:bg-zinc-900/95 backdrop-blur-xs border-b border-stone-300/90 dark:border-zinc-800 text-stone-900 dark:text-zinc-100 select-none shrink-0 z-20 transition-colors">
        {/* Brand & Document Title */}
        <div className="flex items-center gap-3 shrink-0 min-w-0">
          <div className="flex items-center gap-2">
            <div className="skeuo-seal w-7 h-7 rounded-[5px] bg-amber-500/15 dark:bg-amber-400/15 border border-amber-600/35 flex items-center justify-center font-bold text-amber-800 dark:text-amber-300 font-mono text-sm">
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
            {isEditingTitle && !readOnly ? (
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
                className="skeuo-recessed px-2 py-0.5 text-xs font-semibold bg-white dark:bg-zinc-800 border border-amber-500 rounded-[4px] focus:outline-none w-full"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!readOnly) setIsEditingTitle(true);
                }}
                disabled={readOnly}
                className={`text-xs font-semibold text-stone-700 dark:text-zinc-300 truncate text-left block w-full ${
                  readOnly
                    ? 'cursor-default'
                    : 'hover:text-stone-900 dark:hover:text-zinc-100 hover:underline decoration-stone-300 dark:decoration-zinc-700 cursor-pointer'
                }`}
                title={readOnly ? documentTitle : 'Click to rename document'}
              >
                {documentTitle}
              </button>
            )}
          </div>

          {/* Autosave Status Indicator */}
          <div className="hidden md:flex items-center gap-1 text-[11px] font-mono text-stone-400 dark:text-zinc-500 ml-1 shrink-0">
            {saveStatus === 'saving' ? (
              <span className="text-amber-600 dark:text-amber-400">saving...</span>
            ) : (
              <span className="inline-flex items-center gap-1 text-stone-400 dark:text-zinc-500">
                <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-500" />
                <span>saved</span>
              </span>
            )}
          </div>
        </div>

        {/* Right Actions: Mode Button + Tactile Read-Only Switch + Context Slice + Options Menu */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Interactive Mode & Theme Indicator Button */}
          <div className="hidden sm:flex items-center gap-1.5">
            {documentMode === 'plain' ? (
              <button
                type="button"
                onClick={() => setIsOptionsOpen(true)}
                className="skeuo-btn cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-medium bg-white dark:bg-zinc-800 text-stone-700 dark:text-zinc-300 px-2.5 py-1 rounded-[5px] border border-stone-300/90 dark:border-zinc-700"
                title="Plain Outliner Mode. Click to open options."
              >
                <Feather className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                <span>Plain Outliner</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsOptionsOpen(true)}
                className="skeuo-btn cursor-pointer inline-flex items-center gap-1.5 text-[11px] font-medium bg-purple-50 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 px-2.5 py-1 rounded-[5px] border border-purple-200 dark:border-purple-800"
                title="Agentic Architecture Mode. Click to open options."
              >
                <Sparkles className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                <span>Agentic Architecture</span>
              </button>
            )}

            <span className="text-[11px] font-mono text-stone-500 dark:text-zinc-400 px-1">
              {themeNames[canvasTheme]}
            </span>
          </div>

          {/* Read-Only Seamless Reader Tactile Toggle Switch */}
          {onToggleReadOnly && (
            <button
              type="button"
              onClick={onToggleReadOnly}
              aria-pressed={readOnly}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[5px] text-xs font-medium transition-all cursor-pointer whitespace-nowrap border ${
                readOnly
                  ? 'skeuo-btn-depressed bg-amber-500/20 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 border-amber-600/60 font-semibold'
                  : 'skeuo-btn bg-white dark:bg-zinc-800 text-stone-700 dark:text-zinc-200 border-stone-300/90 dark:border-zinc-700'
              }`}
              title={
                readOnly
                  ? 'Read-Only Seamless Reader Active (Click to return to editing)'
                  : 'Toggle Read-Only Seamless Reader (fades card borders for reading and text selection)'
              }
            >
              <BookOpen
                className={`w-3.5 h-3.5 ${
                  readOnly
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-stone-600 dark:text-zinc-400'
                }`}
              />
              <span className="hidden sm:inline">{readOnly ? 'Reading' : 'Read-Only'}</span>
            </button>
          )}

          {/* Inspect Context Slice Drawer (Primary Tactile Button) */}
          <button
            type="button"
            onClick={() => onOpenInspectSlice()}
            className="skeuo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-white text-xs font-semibold rounded-[5px] transition-all cursor-pointer whitespace-nowrap"
            title="Inspect Compiled Context Slice (XML & Markdown)"
          >
            <Cpu className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Context Slice</span>
          </button>

          {/* Options / Settings Menu Button */}
          <button
            type="button"
            onClick={() => setIsOptionsOpen(true)}
            className="skeuo-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[5px] text-xs font-medium bg-white dark:bg-zinc-800 text-stone-700 dark:text-zinc-200 border border-stone-300/90 dark:border-zinc-700 transition-all cursor-pointer whitespace-nowrap"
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
        readOnly={readOnly}
        onToggleReadOnly={onToggleReadOnly}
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
