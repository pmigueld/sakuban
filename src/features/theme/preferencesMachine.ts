import { setup, assign, fromCallback } from 'xstate';
import { CanvasTheme, EffectiveTheme, ActiveHighlightStyle } from './types';
import { THEME_META_COLORS } from './themeConstants';

export interface PreferencesContext {
  canvasTheme: CanvasTheme;
  systemIsDark: boolean;
  activeHighlightStyle: ActiveHighlightStyle;
  readOnly: boolean;
}

export type PreferencesEvent =
  | { type: 'SET_THEME'; theme: CanvasTheme }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'SET_HIGHLIGHT_STYLE'; style: ActiveHighlightStyle }
  | { type: 'SET_READ_ONLY'; readOnly: boolean }
  | { type: 'TOGGLE_READ_ONLY' };

const THEME_KEY = 'sakuban_canvas_theme';
const HIGHLIGHT_KEY = 'sakuban_active_highlight_style';
const READ_ONLY_KEY = 'sakuban_read_only';

const CANVAS_THEMES: CanvasTheme[] = [
  'system',
  'paper',
  'ocean',
  'dark',
  'solarized-dark',
  'solarized-light',
];

const HIGHLIGHT_STYLES: ActiveHighlightStyle[] = ['blue', 'emerald', 'violet', 'amber'];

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

function readInitialPreferences(): PreferencesContext {
  const storedTheme = readStored(THEME_KEY);
  const storedHighlight = readStored(HIGHLIGHT_KEY);

  return {
    canvasTheme: CANVAS_THEMES.find((theme) => theme === storedTheme) ?? 'system',
    systemIsDark: systemPrefersDark(),
    activeHighlightStyle: HIGHLIGHT_STYLES.find((style) => style === storedHighlight) ?? 'blue',
    readOnly: readStored(READ_ONLY_KEY) === 'true',
  };
}

export function computeEffectiveTheme(
  canvasTheme: CanvasTheme,
  systemIsDark: boolean
): EffectiveTheme {
  if (canvasTheme === 'system') {
    return systemIsDark ? 'dark' : 'paper';
  }
  return canvasTheme;
}

export function applyThemeToDOM(effectiveTheme: EffectiveTheme): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  const isDark = effectiveTheme === 'dark' || effectiveTheme === 'solarized-dark';

  root.classList.remove(
    'dark',
    'theme-ocean',
    'theme-paper',
    'theme-dark',
    'theme-solarized-dark',
    'theme-solarized-light'
  );

  if (isDark) {
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  } else {
    root.style.colorScheme = 'light';
  }

  root.classList.add(`theme-${effectiveTheme}`);

  const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (metaTheme) {
    metaTheme.content = THEME_META_COLORS[effectiveTheme] || '#09090b';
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
    applyTheme: ({ context }) => {
      applyThemeToDOM(computeEffectiveTheme(context.canvasTheme, context.systemIsDark));
    },
    persistTheme: ({ context }) => {
      writeStored(THEME_KEY, context.canvasTheme);
    },
    persistHighlightStyle: ({ context }) => {
      writeStored(HIGHLIGHT_KEY, context.activeHighlightStyle);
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
  entry: ['applyTheme'],
  states: {
    active: {
      invoke: { src: 'systemTheme' },
      on: {
        SET_THEME: {
          actions: [
            assign({
              canvasTheme: ({ event }) => event.theme,
            }),
            'applyTheme',
            'persistTheme',
          ],
        },
        SYSTEM_DARK_CHANGED: {
          actions: [
            assign({
              systemIsDark: ({ event }) => event.isDark,
            }),
            'applyTheme',
          ],
        },
        SET_HIGHLIGHT_STYLE: {
          actions: [
            assign({
              activeHighlightStyle: ({ event }) => event.style,
            }),
            'persistHighlightStyle',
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
