import fc from 'fast-check';
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, THEME_OPTIONS } from '../../features/theme/themeConstants';
import type { Accent, Mode, Palette, Theme } from '../../features/theme/types';
import type { PreferencesEvent } from '../../features/theme/preferencesMachine';

export const THEMES = THEME_OPTIONS.map((option) => option.id);
export const MODES = MODE_OPTIONS.map((option) => option.id);
export const PALETTES = PALETTE_OPTIONS.map((option) => option.id);
export const ACCENTS = ACCENT_OPTIONS.map((option) => option.id);
export const LEGACY_THEMES = ['system', 'paper', 'ocean', 'dark', 'solarized-dark', 'solarized-light'];

export const STORAGE_KEYS = [
  'sakuban_theme',
  'sakuban_mode',
  'sakuban_palette',
  'sakuban_active_highlight_style',
  'sakuban_read_only',
  'sakuban_canvas_theme',
];

export interface Stored {
  theme: string | null;
  mode: string | null;
  palette: string | null;
  accent: string | null;
  readOnly: string | null;
  legacy: string | null;
}

export const arbitraryStoredString = fc.oneof(
  fc.constant(null),
  fc.constantFrom(...THEMES, ...MODES, ...PALETTES, ...ACCENTS, ...LEGACY_THEMES, 'true', 'false'),
  fc.string({ maxLength: 64 }),
  fc.jsonValue({ maxDepth: 3 }).map((value) => JSON.stringify(value) ?? '')
);

export const arbitraryStored: fc.Arbitrary<Stored> = fc.record({
  theme: arbitraryStoredString,
  mode: arbitraryStoredString,
  palette: arbitraryStoredString,
  accent: arbitraryStoredString,
  readOnly: arbitraryStoredString,
  legacy: arbitraryStoredString,
});

export function putStored(stored: Stored): void {
  const pairs: Array<[string, string | null]> = [
    ['sakuban_theme', stored.theme],
    ['sakuban_mode', stored.mode],
    ['sakuban_palette', stored.palette],
    ['sakuban_active_highlight_style', stored.accent],
    ['sakuban_read_only', stored.readOnly],
    ['sakuban_canvas_theme', stored.legacy],
  ];
  for (const [key, value] of pairs) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }
}

export function clearStored(): void {
  for (const key of STORAGE_KEYS) localStorage.removeItem(key);
}

const arbitraryTheme: fc.Arbitrary<Theme> = fc.constantFrom(...THEMES);
const arbitraryMode: fc.Arbitrary<Mode> = fc.constantFrom(...MODES);
const arbitraryPalette: fc.Arbitrary<Palette> = fc.constantFrom(...PALETTES);
const arbitraryAccent: fc.Arbitrary<Accent> = fc.constantFrom(...ACCENTS);

export const arbitraryEvent: fc.Arbitrary<PreferencesEvent> = fc.oneof(
  arbitraryTheme.map((theme): PreferencesEvent => ({ type: 'SET_THEME', theme })),
  arbitraryMode.map((mode): PreferencesEvent => ({ type: 'SET_MODE', mode })),
  arbitraryPalette.map((palette): PreferencesEvent => ({ type: 'SET_PALETTE', palette })),
  arbitraryAccent.map((accent): PreferencesEvent => ({ type: 'SET_ACCENT', accent })),
  fc.boolean().map((isDark): PreferencesEvent => ({ type: 'SYSTEM_DARK_CHANGED', isDark })),
  fc.boolean().map((readOnly): PreferencesEvent => ({ type: 'SET_READ_ONLY', readOnly })),
  fc.constant({ type: 'TOGGLE_READ_ONLY' })
);

export const arbitraryEvents: fc.Arbitrary<PreferencesEvent[]> = fc.array(arbitraryEvent, { maxLength: 12 });

export const arbitraryAppearanceEvent: fc.Arbitrary<PreferencesEvent> = fc.oneof(
  arbitraryTheme.map((theme): PreferencesEvent => ({ type: 'SET_THEME', theme })),
  arbitraryMode.map((mode): PreferencesEvent => ({ type: 'SET_MODE', mode })),
  arbitraryPalette.map((palette): PreferencesEvent => ({ type: 'SET_PALETTE', palette })),
  arbitraryAccent.map((accent): PreferencesEvent => ({ type: 'SET_ACCENT', accent })),
  fc.boolean().map((isDark): PreferencesEvent => ({ type: 'SYSTEM_DARK_CHANGED', isDark }))
);

export const arbitraryAppearanceEvents: fc.Arbitrary<PreferencesEvent[]> = fc.array(arbitraryAppearanceEvent, { maxLength: 12 });
