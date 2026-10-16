import { setup, assign } from 'xstate';
import { CanvasTheme, EffectiveTheme, ActiveHighlightStyle } from './types';
import { THEME_META_COLORS } from './themeConstants';

export interface PreferencesContext {
  canvasTheme: CanvasTheme;
  systemIsDark: boolean;
  showAllCards: boolean;
  zenModeOverride: boolean | null;
  activeHighlightStyle: ActiveHighlightStyle;
}

export type PreferencesEvent =
  | { type: 'SET_THEME'; theme: CanvasTheme }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'TOGGLE_SHOW_ALL_CARDS'; showAll?: boolean }
  | { type: 'TOGGLE_ZEN_MODE'; enabled?: boolean }
  | { type: 'RESET_ZEN_MODE' }
  | { type: 'SET_HIGHLIGHT_STYLE'; style: ActiveHighlightStyle };

function readInitialPreferences(): PreferencesContext {
  let canvasTheme: CanvasTheme = 'system';
  let showAllCards = false;
  let activeHighlightStyle: ActiveHighlightStyle = 'blue';

  if (typeof window !== 'undefined') {
    const savedTheme = localStorage.getItem('sakuban_canvas_theme') as CanvasTheme | null;
    if (
      savedTheme === 'ocean' ||
      savedTheme === 'dark' ||
      savedTheme === 'paper' ||
      savedTheme === 'solarized-dark' ||
      savedTheme === 'solarized-light' ||
      savedTheme === 'system'
    ) {
      canvasTheme = savedTheme;
    }

    showAllCards = localStorage.getItem('sakuban_show_all_cards') === 'true';

    const savedHighlight = localStorage.getItem('sakuban_active_highlight_style') as ActiveHighlightStyle | null;
    if (savedHighlight === 'blue' || savedHighlight === 'emerald' || savedHighlight === 'violet' || savedHighlight === 'amber') {
      activeHighlightStyle = savedHighlight;
    }
  }

  const systemIsDark =
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;

  return {
    canvasTheme,
    systemIsDark,
    showAllCards,
    zenModeOverride: null,
    activeHighlightStyle,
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

export const preferencesMachine = setup({
  types: {
    context: {} as PreferencesContext,
    events: {} as PreferencesEvent,
  },
  actions: {
    syncDOMAndStorage: ({ context }) => {
      const effective = computeEffectiveTheme(context.canvasTheme, context.systemIsDark);
      applyThemeToDOM(effective);

      if (typeof window !== 'undefined') {
        localStorage.setItem('sakuban_canvas_theme', context.canvasTheme);
        localStorage.setItem('sakuban_show_all_cards', context.showAllCards ? 'true' : 'false');
        localStorage.setItem('sakuban_active_highlight_style', context.activeHighlightStyle);
      }
    },
  },
}).createMachine({
  id: 'preferences',
  initial: 'active',
  context: () => readInitialPreferences(),
  entry: ['syncDOMAndStorage'],
  states: {
    active: {
      on: {
        SET_THEME: {
          actions: [
            assign({
              canvasTheme: ({ event }) => event.theme,
            }),
            'syncDOMAndStorage',
          ],
        },
        SYSTEM_DARK_CHANGED: {
          actions: [
            assign({
              systemIsDark: ({ event }) => event.isDark,
            }),
            'syncDOMAndStorage',
          ],
        },
        TOGGLE_SHOW_ALL_CARDS: {
          actions: [
            assign({
              showAllCards: ({ context, event }) =>
                event.showAll !== undefined ? event.showAll : !context.showAllCards,
            }),
            'syncDOMAndStorage',
          ],
        },
        TOGGLE_ZEN_MODE: {
          actions: assign({
            zenModeOverride: ({ context, event }) =>
              event.enabled !== undefined
                ? event.enabled
                : context.zenModeOverride === null
                ? false
                : !context.zenModeOverride,
          }),
        },
        RESET_ZEN_MODE: {
          actions: assign({
            zenModeOverride: null,
          }),
        },
        SET_HIGHLIGHT_STYLE: {
          actions: [
            assign({
              activeHighlightStyle: ({ event }) => event.style,
            }),
            'syncDOMAndStorage',
          ],
        },
      },
    },
  },
});
