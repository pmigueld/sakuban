export type Theme = 'modern' | 'retro';

export type Mode = 'system' | 'light' | 'dark';

export type Accent = 'blue' | 'emerald' | 'violet' | 'amber';

export type Palette = 'neutral' | 'catppuccin' | 'solarized';

export interface ThemeOption {
  id: Theme;
  name: string;
  desc: string;
}

export interface ModeOption {
  id: Mode;
  name: string;
}

export interface PaletteOption {
  id: Palette;
  name: string;
}

export interface AccentOption {
  id: Accent;
  name: string;
}
