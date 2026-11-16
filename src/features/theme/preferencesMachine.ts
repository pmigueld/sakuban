import { setup, assign, fromCallback } from 'xstate';
import { Accent, Mode, Palette, Theme } from './types';
import { themeColor } from './themeConstants';

export interface PreferencesContext {
  theme: Theme;
  mode: Mode;
  palette: Palette;
  systemIsDark: boolean;
  accent: Accent;
  readOnly: boolean;
}

export type PreferencesEvent =
  | { type: 'SET_THEME'; theme: Theme }
  | { type: 'SET_MODE'; mode: Mode }
  | { type: 'SET_PALETTE'; palette: Palette }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'SET_ACCENT'; accent: Accent }
  | { type: 'SET_READ_ONLY'; readOnly: boolean }
  | { type: 'TOGGLE_READ_ONLY' };

const THEME_KEY = 'sakuban_theme';
const MODE_KEY = 'sakuban_mode';
const PALETTE_KEY = 'sakuban_palette';
const ACCENT_KEY = 'sakuban_active_highlight_style';
const READ_ONLY_KEY = 'sakuban_read_only';
// Read once to migrate readers from the five-theme build; never written again.
const LEGACY_THEME_KEY = 'sakuban_canvas_theme';

const THEMES: Theme[] = ['modern', 'retro'];
const MODES: Mode[] = ['system', 'light', 'dark'];
const PALETTES: Palette[] = ['neutral', 'catppuccin', 'solarized'];
const ACCENTS: Accent[] = ['blue', 'emerald', 'violet', 'amber'];

const LEGACY_THEME_CLASSES = ['theme-ocean', 'theme-paper', 'theme-dark', 'theme-solarized-dark', 'theme-solarized-light'];
const PALETTE_CLASSES = ['palette-catppuccin', 'palette-solarized'];

const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

/** Storage can be missing or refuse access (private browsing, disabled storage, quota). */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A write that fails leaves the preference in memory: it lasts for this page only. */
function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to do; the machine still holds the choice.
  }
}

/** A browser or test without matchMedia counts as "not dark". */
function systemPrefersDark(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(SYSTEM_THEME_QUERY).matches;
  } catch {
    return false;
  }
}

/** The mode a reader had under the old five themes, so their choice of light or dark carries over. */
function modeFromLegacyTheme(legacy: string | null): Mode {
  if (legacy === 'dark' || legacy === 'solarized-dark') return 'dark';
  if (legacy === 'paper' || legacy === 'solarized-light' || legacy === 'ocean') return 'light';
  return 'system';
}

/** The palette a reader had under the old five themes: Solarized carries over, every other look is Neutral. */
function paletteFromLegacyTheme(legacy: string | null): Palette {
  return legacy === 'solarized-dark' || legacy === 'solarized-light' ? 'solarized' : 'neutral';
}

function readInitialPreferences(): PreferencesContext {
  const storedTheme = readStored(THEME_KEY);
  const storedMode = readStored(MODE_KEY);
  const storedPalette = readStored(PALETTE_KEY);
  const storedAccent = readStored(ACCENT_KEY);

  const chosenTheme = THEMES.find((theme) => theme === storedTheme);
  const chosenMode = MODES.find((mode) => mode === storedMode);
  const chosenPalette = PALETTES.find((palette) => palette === storedPalette);

  return {
    theme: chosenTheme ?? 'modern',
    mode: chosenMode ?? (chosenTheme ? 'system' : modeFromLegacyTheme(readStored(LEGACY_THEME_KEY))),
    // The old theme speaks only while nothing newer is stored: a palette this build does not know is Neutral.
    palette: chosenPalette ?? (chosenTheme || storedPalette !== null ? 'neutral' : paletteFromLegacyTheme(readStored(LEGACY_THEME_KEY))),
    systemIsDark: systemPrefersDark(),
    accent: ACCENTS.find((accent) => accent === storedAccent) ?? 'blue',
    readOnly: readStored(READ_ONLY_KEY) === 'true',
  };
}

/** Only modern has a dark look; retro is always a light desk. */
export function isDark(theme: Theme, mode: Mode, systemIsDark: boolean): boolean {
  if (theme !== 'modern') return false;
  return mode === 'dark' || (mode === 'system' && systemIsDark);
}

export function applyAppearanceToDOM(appearance: { theme: Theme; palette: Palette; dark: boolean; accent: Accent }): void {
  if (typeof document === 'undefined') return;

  const { theme, palette, dark, accent } = appearance;
  const root = document.documentElement;

  root.classList.remove('theme-modern', 'theme-retro', 'dark', ...PALETTE_CLASSES, ...LEGACY_THEME_CLASSES);
  root.classList.add(`theme-${theme}`);
  // Retro is one look, so only Modern carries a palette; Neutral is the absence of a class.
  if (theme === 'modern' && palette !== 'neutral') root.classList.add(`palette-${palette}`);
  if (dark) root.classList.add('dark');
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.accent = accent;

  const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (metaTheme) {
    metaTheme.content = themeColor(theme, palette, dark);
  }
}

/**
 * The OS dark-mode listener lives in the machine, so the machine alone knows
 * when the system theme changes; nothing outside it has to wire this up.
 */
const systemTheme = fromCallback(({ sendBack }) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

  let media: MediaQueryList;
  try {
    media = window.matchMedia(SYSTEM_THEME_QUERY);
  } catch {
    return;
  }
  if (typeof media.addEventListener !== 'function') return;

  const onChange = (event: MediaQueryListEvent) => {
    const changed: PreferencesEvent = { type: 'SYSTEM_DARK_CHANGED', isDark: event.matches };
    sendBack(changed);
  };
  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
});

export const preferencesMachine = setup({
  types: {
    context: {} as PreferencesContext,
    events: {} as PreferencesEvent,
  },
  actors: {
    systemTheme,
  },
  actions: {
    applyAppearance: ({ context }) => {
      applyAppearanceToDOM({
        theme: context.theme,
        palette: context.palette,
        dark: isDark(context.theme, context.mode, context.systemIsDark),
        accent: context.accent,
      });
    },
    persistTheme: ({ context }) => {
      writeStored(THEME_KEY, context.theme);
    },
    persistMode: ({ context }) => {
      writeStored(MODE_KEY, context.mode);
    },
    persistPalette: ({ context }) => {
      writeStored(PALETTE_KEY, context.palette);
    },
    persistAccent: ({ context }) => {
      writeStored(ACCENT_KEY, context.accent);
    },
    persistReadOnly: ({ context }) => {
      writeStored(READ_ONLY_KEY, String(context.readOnly));
    },
  },
}).createMachine({
  id: 'preferences',
  initial: 'active',
  context: () => readInitialPreferences(),
  // Paint the stored preferences once; what was just read needs no writing back.
  entry: ['applyAppearance'],
  states: {
    active: {
      invoke: { src: 'systemTheme' },
      on: {
        SET_THEME: {
          actions: [
            assign({
              theme: ({ event }) => event.theme,
            }),
            'applyAppearance',
            'persistTheme',
            // A mode or palette carried over from the old themes is only in memory until now; once
            // a theme is saved it would stop being read, so both are saved with it.
            'persistMode',
            'persistPalette',
          ],
        },
        SET_MODE: {
          actions: [
            assign({
              mode: ({ event }) => event.mode,
            }),
            'applyAppearance',
            'persistMode',
          ],
        },
        SET_PALETTE: {
          actions: [
            assign({
              palette: ({ event }) => event.palette,
            }),
            'applyAppearance',
            'persistPalette',
          ],
        },
        SYSTEM_DARK_CHANGED: {
          actions: [
            assign({
              systemIsDark: ({ event }) => event.isDark,
            }),
            'applyAppearance',
          ],
        },
        SET_ACCENT: {
          actions: [
            assign({
              accent: ({ event }) => event.accent,
            }),
            'applyAppearance',
            'persistAccent',
          ],
        },
        SET_READ_ONLY: {
          actions: [
            assign({
              readOnly: ({ event }) => event.readOnly,
            }),
            'persistReadOnly',
          ],
        },
        TOGGLE_READ_ONLY: {
          actions: [
            assign({
              readOnly: ({ context }) => !context.readOnly,
            }),
            'persistReadOnly',
          ],
        },
      },
    },
  },
});
