import React from 'react';

export const ShortcutsList: React.FC = () => {
  return (
    <div className="space-y-3">
      <div className="divide-y divide-stone-100 dark:divide-zinc-800 text-xs">
        <div className="flex items-center justify-between py-2">
          <span className="text-stone-700 dark:text-zinc-300 font-medium">Pan canvas (2D scroll)</span>
          <span className="font-mono text-stone-500 dark:text-zinc-400 text-[11px] flex items-center gap-1">
            <kbd className="bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-1.5 py-0.5 rounded">Drag Canvas</kbd>
            <span>or</span>
            <kbd className="bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 px-1.5 py-0.5 rounded">Space + Drag</kbd>
          </span>
        </div>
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
  );
};
