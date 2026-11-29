import { setup, assign, fromCallback } from 'xstate';
import { Accent, Mode } from './types';
import { PALETTES, Palette, paletteColor } from './appearance';

export interface PreferencesContext {
  mode: Mode;
  palette: Palette;
  systemIsDark: boolean;
  accent: Accent;
  readOnly: boolean;
}

export type PreferencesEvent =
  | { type: 'SET_MODE'; mode: Mode }
  | { type: 'SET_PALETTE'; palette: Palette }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'SET_ACCENT'; accent: Accent }
  | { type: 'SET_READ_ONLY'; readOnly: boolean }
  | { type: 'TOGGLE_READ_ONLY' };

const MODE_KEY = 'sakuban_mode';
const PALETTE_KEY = 'sakuban_palette';
const ACCENT_KEY = 'sakuban_active_highlight_style';
const READ_ONLY_KEY = 'sakuban_read_only';
const LEGACY_THEME_KEY = 'sakuban_canvas_theme';

const MODES: Mode[] = ['system', 'light', 'dark'];
const PALETTE_IDS: Palette[] = PALETTES.map(({ id }) => id);
const ACCENTS: Accent[] = ['blue', 'emerald', 'violet', 'amber'];

const PALETTE_CLASSES = PALETTE_IDS.filter((id) => id !== 'neutral').map((id) => `palette-${id}`);

const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function systemPrefersDark(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(SYSTEM_THEME_QUERY).matches;
  } catch {
    return false;
  }
}

function modeFromLegacyTheme(legacy: string | null): Mode {
  if (legacy === 'dark' || legacy === 'solarized-dark') return 'dark';
  if (legacy === 'paper' || legacy === 'solarized-light' || legacy === 'ocean') return 'light';
  return 'system';
}

function paletteFromLegacyTheme(legacy: string | null): Palette {
  return legacy === 'solarized-dark' || legacy === 'solarized-light' ? 'solarized' : 'neutral';
}

function readInitialPreferences(): PreferencesContext {
  const storedMode = readStored(MODE_KEY);
  const storedPalette = readStored(PALETTE_KEY);
  const storedAccent = readStored(ACCENT_KEY);

  const chosenMode = MODES.find((mode) => mode === storedMode);
  const chosenPalette = PALETTE_IDS.find((palette) => palette === storedPalette);

  return {
    mode: chosenMode ?? modeFromLegacyTheme(readStored(LEGACY_THEME_KEY)),
    palette: chosenPalette ?? (storedPalette !== null ? 'neutral' : paletteFromLegacyTheme(readStored(LEGACY_THEME_KEY))),
    systemIsDark: systemPrefersDark(),
    accent: ACCENTS.find((accent) => accent === storedAccent) ?? 'blue',
    readOnly: readStored(READ_ONLY_KEY) === 'true',
  };
}

export function isDark(mode: Mode, systemIsDark: boolean): boolean {
  return mode === 'dark' || (mode === 'system' && systemIsDark);
}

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
      if (typeof document === 'undefined') return;
      const { palette, mode, accent, systemIsDark } = context;
      const dark = isDark(mode, systemIsDark);
      const root = document.documentElement;

      root.classList.remove('dark', ...PALETTE_CLASSES);
      if (palette !== 'neutral') root.classList.add(`palette-${palette}`);
      if (dark) root.classList.add('dark');
      root.style.colorScheme = dark ? 'dark' : 'light';
      root.dataset.accent = accent;

      const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
      if (metaTheme) metaTheme.content = paletteColor(palette, dark);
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
  entry: ['applyAppearance'],
  states: {
    active: {
      invoke: { src: 'systemTheme' },
      on: {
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
