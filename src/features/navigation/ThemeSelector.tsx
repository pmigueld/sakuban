import React, { useState } from 'react';
import { CanvasTheme } from '../../types';
import { Check } from 'lucide-react';

export interface ThemeItem {
  id: CanvasTheme;
  name: string;
  category: 'adaptive' | 'dark' | 'light';
  tag: string;
  desc: string;
  swatches: string[];
}

export const SUPPORTED_THEMES: ThemeItem[] = [
  {
    id: 'system',
    name: 'System Auto',
    category: 'adaptive',
    tag: 'Adaptive',
    desc: 'Matches browser and OS dark or light mode dynamically',
    swatches: ['#09090b', '#f8f6f0', '#b58900', '#2563eb'],
  },
  {
    id: 'dark',
    name: 'Dark Studio',
    category: 'dark',
    tag: 'Zinc Dark',
    desc: 'Minimal deep zinc contrast engineered for night writing',
    swatches: ['#09090b', '#18181b', '#27272a', '#f59e0b'],
  },
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    category: 'dark',
    tag: 'Ethan Schoonover',
    desc: 'Base03 teal-dark canvas with base02 cards & cyan accents',
    swatches: ['#002b36', '#073642', '#839496', '#2aa198'],
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    category: 'light',
    tag: 'Ethan Schoonover',
    desc: 'Base3 warm cream canvas with base2 cards & blue accents',
    swatches: ['#fdf6e3', '#eee8d5', '#657b83', '#268bd2'],
  },
  {
    id: 'paper',
    name: 'Warm Paper',
    category: 'light',
    tag: 'Outliner Classic',
    desc: 'Tactile cream outliner canvas with subtle warm tones',
    swatches: ['#f8f6f0', '#ffffff', '#e7e5e4', '#d97706'],
  },
  {
    id: 'ocean',
    name: 'Gingko Ocean',
    category: 'light',
    tag: 'Gingko Classic',
    desc: 'Classic deep blue canvas with luminous white cards',
    swatches: ['#1b74b3', '#ffffff', '#125d91', '#f59e0b'],
  },
];

export interface ThemeSelectorProps {
  currentTheme: CanvasTheme;
  onSelectTheme: (theme: CanvasTheme) => void;
}

export const ThemeSelector: React.FC<ThemeSelectorProps> = ({ currentTheme, onSelectTheme }) => {
  const [filter, setFilter] = useState<'all' | 'dark' | 'light'>('all');

  const filteredThemes = SUPPORTED_THEMES.filter((t) => {
    if (filter === 'all') return true;
    if (filter === 'dark') return t.category === 'dark' || t.category === 'adaptive';
    if (filter === 'light') return t.category === 'light' || t.category === 'adaptive';
    return true;
  });

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <label className="text-xs font-bold text-stone-800 dark:text-zinc-200 uppercase tracking-wider font-mono">
            Canvas Theme
          </label>
          <span className="text-[10px] font-mono text-stone-400 dark:text-zinc-500">
            ({SUPPORTED_THEMES.length} themes)
          </span>
        </div>
        <div className="flex items-center gap-1 bg-stone-100 dark:bg-zinc-800/80 p-0.5 rounded-lg text-[11px] font-medium border border-stone-200/60 dark:border-zinc-700/60">
          {(['all', 'dark', 'light'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilter(cat)}
              className={`px-2 py-0.5 rounded-md capitalize transition-colors cursor-pointer ${
                filter === cat
                  ? 'bg-white dark:bg-zinc-700 text-stone-900 dark:text-zinc-100 shadow-2xs font-semibold'
                  : 'text-stone-500 dark:text-zinc-400 hover:text-stone-800 dark:hover:text-zinc-200'
              }`}
            >
              {cat === 'all' ? 'All (6)' : cat}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {filteredThemes.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelectTheme(t.id)}
            className={`group relative flex flex-col text-left p-3 rounded-xl border transition-all cursor-pointer ${
              currentTheme === t.id
                ? 'border-amber-500 ring-2 ring-amber-500/25 bg-amber-50/40 dark:bg-amber-950/20 shadow-xs'
                : 'border-stone-200 dark:border-zinc-800 hover:border-stone-300 dark:hover:border-zinc-700 bg-white dark:bg-zinc-900'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1 p-1 rounded-md bg-stone-100 dark:bg-zinc-800 border border-stone-200/80 dark:border-zinc-700/80">
                {t.swatches.map((color, idx) => (
                  <span
                    key={idx}
                    className="w-3.5 h-3.5 rounded-full border border-black/10 shadow-2xs shrink-0"
                    style={{ backgroundColor: color }}
                    title={`Theme color ${idx + 1}: ${color}`}
                  />
                ))}
              </div>
              {currentTheme === t.id ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/80 px-1.5 py-0.5 rounded">
                  <Check className="w-3 h-3" />
                  <span>Active</span>
                </span>
              ) : (
                <span className="text-[10px] font-mono text-stone-400 dark:text-zinc-500">
                  {t.tag}
                </span>
              )}
            </div>
            <span className="text-xs font-bold text-stone-900 dark:text-zinc-100 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
              {t.name}
            </span>
            <span className="text-[11px] text-stone-500 dark:text-zinc-400 mt-1 line-clamp-2 leading-relaxed">
              {t.desc}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
