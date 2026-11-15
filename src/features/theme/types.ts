import type { BuiltInThemeId, PublishedTheme } from '../../core/theme';

/** What the reader chose: `system`, a built-in theme, or the id of a published theme. */
export type CanvasTheme = string;

/** What is painted: a built-in theme by name, or a published theme with its colours. */
export type EffectiveTheme = BuiltInThemeId | PublishedTheme;

/**
 * The reader's accent. `blue` is the accent a theme comes with, which is blue for every built-in
 * theme and whatever a published theme says; the others replace it.
 */
export type ActiveHighlightStyle = 'blue' | 'emerald' | 'violet' | 'amber';

export interface ThemeOption {
  id: 'system' | BuiltInThemeId;
  name: string;
  category: 'adaptive' | 'dark' | 'light';
  tag: string;
  desc: string;
  swatches: string[];
}
