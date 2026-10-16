import React, { useState, useEffect } from 'react';
import { DocumentState } from '../../types';
import { markdownToTree, treeToMarkdown } from '../../lib/markdownEngine';
import { X, Upload, AlertCircle, RefreshCw } from 'lucide-react';

export interface MarkdownImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentDoc: DocumentState;
  onApplyMarkdown: (newDoc: DocumentState) => void;
}

export const MarkdownImportModal: React.FC<MarkdownImportModalProps> = ({
  isOpen,
  onClose,
  currentDoc,
  onApplyMarkdown,
}) => {
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setContent(treeToMarkdown(currentDoc));
      setError(null);
    }
  }, [isOpen, currentDoc]);

  if (!isOpen) return null;

  const handleApply = () => {
    try {
      const parsed = markdownToTree(content);
      if (Object.keys(parsed.cards).length === 0) {
        setError('Could not extract any cards from markdown. Please provide at least one heading or text.');
        return;
      }
      onApplyMarkdown(parsed);
      onClose();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to parse markdown';
      setError(msg);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result;
      if (typeof text === 'string') {
        setContent(text);
        setError(null);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/40 dark:bg-black/70 backdrop-blur-2xs animate-in fade-in duration-150">
      <div className="w-full max-w-3xl bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl border border-stone-200 dark:border-zinc-800 flex flex-col max-h-[85vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950/40">
          <div>
            <h3 className="text-base font-bold text-stone-900 dark:text-zinc-100">
              Raw Markdown Bi-Directional Sync
            </h3>
            <p className="text-xs text-stone-500 dark:text-zinc-400">
              Edit raw ATX headings or import an existing specification file. Metadata is preserved via invisible comments.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 p-6 flex flex-col gap-3 overflow-hidden">
          {error && (
            <div className="flex items-center gap-2 p-3 text-xs rounded-lg bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-stone-500 dark:text-zinc-400">
            <span className="font-mono text-[11px]">
              Headings (# to ######) map directly to Miller columns 1 through 6
            </span>

            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-stone-700 dark:text-zinc-300 bg-stone-100 dark:bg-zinc-800 hover:bg-stone-200 dark:hover:bg-zinc-700 rounded-md cursor-pointer transition-colors">
              <Upload className="w-3.5 h-3.5" />
              <span>Upload .md file</span>
              <input
                type="file"
                accept=".md,text/markdown,text/plain"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={18}
            className="flex-1 w-full p-4 font-mono text-xs text-stone-800 dark:text-zinc-200 bg-stone-50 dark:bg-zinc-950 border border-stone-300 dark:border-zinc-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none custom-horizontal-scroll"
            placeholder="# 1. Root Specification..."
          />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-zinc-950 border-t border-stone-200 dark:border-zinc-800">
          <span className="text-xs text-stone-500 dark:text-zinc-400 font-mono">
            {content.length} characters · ~{Math.ceil(content.length / 4)} tokens
          </span>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Apply & Rebuild Tree</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
