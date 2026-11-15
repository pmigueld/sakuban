import { setup, assign, fromCallback } from 'xstate';
import { Accent, Mode, Theme } from './types';
import { THEME_META_COLORS } from './themeConstants';

export interface PreferencesContext {
  theme: Theme;
  mode: Mode;
  systemIsDark: boolean;
  accent: Accent;
  readOnly: boolean;
}

export type PreferencesEvent =
  | { type: 'SET_THEME'; theme: Theme }
  | { type: 'SET_MODE'; mode: Mode }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'SET_ACCENT'; accent: Accent }
  | { type: 'SET_READ_ONLY'; readOnly: boolean }
  | { type: 'TOGGLE_READ_ONLY' };

const THEME_KEY = 'sakuban_theme';
const MODE_KEY = 'sakuban_mode';
const ACCENT_KEY = 'sakuban_active_highlight_style';
const READ_ONLY_KEY = 'sakuban_read_only';
// Read once to migrate readers from the five-theme build; never written again.
const LEGACY_THEME_KEY = 'sakuban_canvas_theme';

const THEMES: Theme[] = ['modern', 'retro'];
const MODES: Mode[] = ['system', 'light', 'dark'];
const ACCENTS: Accent[] = ['blue', 'emerald', 'violet', 'amber'];

const LEGACY_THEME_CLASSES = ['theme-ocean', 'theme-paper', 'theme-dark', 'theme-solarized-dark', 'theme-solarized-light'];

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

function readInitialPreferences(): PreferencesContext {
  const storedTheme = readStored(THEME_KEY);
  const storedMode = readStored(MODE_KEY);
  const storedAccent = readStored(ACCENT_KEY);

  const chosenTheme = THEMES.find((theme) => theme === storedTheme);
  const chosenMode = MODES.find((mode) => mode === storedMode);

  return {
    theme: chosenTheme ?? 'modern',
    mode: chosenMode ?? (chosenTheme ? 'system' : modeFromLegacyTheme(readStored(LEGACY_THEME_KEY))),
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

export function applyAppearanceToDOM(appearance: { theme: Theme; dark: boolean; accent: Accent }): void {
  if (typeof document === 'undefined') return;

  const { theme, dark, accent } = appearance;
  const root = document.documentElement;

  root.classList.remove('theme-modern', 'theme-retro', 'dark', ...LEGACY_THEME_CLASSES);
  root.classList.add(`theme-${theme}`);
  if (dark) root.classList.add('dark');
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.accent = accent;

  const metaKey = theme === 'retro' ? 'retro' : dark ? 'modern-dark' : 'modern-light';
  const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (metaTheme) {
    metaTheme.content = THEME_META_COLORS[metaKey];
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
            // A mode carried over from the old themes is only in memory until now; once a theme
            // is saved it would stop being read, so it is saved with it.
            'persistMode',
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
