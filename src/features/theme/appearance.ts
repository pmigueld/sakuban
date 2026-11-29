import type { Accent, Mode, Option } from './types';

export const PALETTES = [
  { id: 'neutral', name: 'Neutral', meta: { light: '#fbfbfc', dark: '#0d0e11' } },
  { id: 'catppuccin', name: 'Catppuccin', meta: { light: '#e6e9ef', dark: '#181825' } },
  { id: 'solarized', name: 'Solarized', meta: { light: '#f5eedb', dark: '#00242d' } },
] as const;

export type Palette = (typeof PALETTES)[number]['id'];

export type PaletteEntry = (typeof PALETTES)[number];

export const PALETTE_OPTIONS: Option<Palette>[] = PALETTES.map(({ id, name }) => ({ id, name }));

export const MODE_OPTIONS: Option<Mode>[] = [
  { id: 'system', name: 'Auto' },
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
];

export const ACCENT_OPTIONS: Option<Accent>[] = [
  { id: 'blue', name: 'Blue' },
  { id: 'emerald', name: 'Emerald' },
  { id: 'violet', name: 'Violet' },
  { id: 'amber', name: 'Amber' },
];

const BY_ID = Object.fromEntries(PALETTES.map((entry) => [entry.id, entry])) as Record<Palette, PaletteEntry>;

export function paletteColor(palette: Palette, dark: boolean): string {
  return BY_ID[palette].meta[dark ? 'dark' : 'light'];
}
