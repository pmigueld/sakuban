export type Theme = 'modern' | 'retro';

export type Mode = 'system' | 'light' | 'dark';

export type Accent = 'blue' | 'emerald' | 'violet' | 'amber';

export type Palette = 'neutral' | 'catppuccin' | 'solarized';

export interface Option<T extends string> {
  id: T;
  name: string;
}
