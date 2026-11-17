import { AccentOption, ModeOption, Palette, PaletteOption, Theme, ThemeOption } from './types';

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: 'modern',
    name: 'Modern',
    desc: 'Quiet surfaces and hairlines, in three sets of colours, light or dark',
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

export const PALETTE_OPTIONS: PaletteOption[] = [
  { id: 'neutral', name: 'Neutral' },
  { id: 'catppuccin', name: 'Catppuccin' },
  { id: 'solarized', name: 'Solarized' },
];

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: 'blue', name: 'Blue' },
  { id: 'emerald', name: 'Emerald' },
  { id: 'violet', name: 'Violet' },
  { id: 'amber', name: 'Amber' },
];

/** The header colour (`--chrome`) of each look, used for the browser's theme-color. */
export const THEME_META_COLORS = {
  neutral: { light: '#fbfbfc', dark: '#0d0e11' },
  catppuccin: { light: '#e6e9ef', dark: '#181825' },
  solarized: { light: '#f5eedb', dark: '#00242d' },
  retro: '#cfd2d7',
} as const;

export function themeColor(theme: Theme, palette: Palette, dark: boolean): string {
  if (theme === 'retro') return THEME_META_COLORS.retro;
  return THEME_META_COLORS[palette][dark ? 'dark' : 'light'];
}
