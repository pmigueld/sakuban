import { AccentOption, ModeOption, ThemeOption } from './types';

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: 'modern',
    name: 'Modern',
    desc: 'Quiet neutral surfaces and hairlines, in light or dark',
  },
  {
    id: 'retro',
    name: 'Retro',
    desc: 'A walnut desk, index cards and buttons you can press',
  },
];

export const MODE_OPTIONS: ModeOption[] = [
  { id: 'system', name: 'Auto' },
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
];

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: 'blue', name: 'Blue', swatch: '#2563eb' },
  { id: 'emerald', name: 'Emerald', swatch: '#0f8a5f' },
  { id: 'violet', name: 'Violet', swatch: '#7048e8' },
  { id: 'amber', name: 'Amber', swatch: '#b8640a' },
];

/** Each theme's --chrome value, used for the browser's theme-color. */
export const THEME_META_COLORS = {
  'modern-light': '#fbfbfc',
  'modern-dark': '#0d0e11',
  retro: '#cfd2d7',
} as const;
