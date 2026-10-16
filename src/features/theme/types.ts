export type CanvasTheme =
  | 'paper'
  | 'ocean'
  | 'dark'
  | 'solarized-dark'
  | 'solarized-light'
  | 'system';

export type EffectiveTheme = 'paper' | 'ocean' | 'dark' | 'solarized-dark' | 'solarized-light';

export type ActiveHighlightStyle = 'blue' | 'emerald' | 'violet' | 'amber';

export interface ThemeOption {
  id: CanvasTheme;
  name: string;
  category: 'adaptive' | 'dark' | 'light';
  tag: string;
  desc: string;
  swatches: string[];
}
