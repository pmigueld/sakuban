import type { BuiltInThemeId } from '../../core/theme';
import { ThemeOption } from './types';

export const THEME_OPTIONS: ThemeOption[] = [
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

export const THEME_NAMES: Record<'system' | BuiltInThemeId, string> = {
  ocean: 'Ocean',
  paper: 'Paper',
  dark: 'Dark Studio',
  'solarized-dark': 'Solarized Dark',
  'solarized-light': 'Solarized Light',
  system: 'Auto',
};

export const THEME_META_COLORS: Record<BuiltInThemeId, string> = {
  ocean: '#125d91',
  paper: '#f8f6f0',
  dark: '#09090b',
  'solarized-dark': '#002b36',
  'solarized-light': '#fdf6e3',
};
