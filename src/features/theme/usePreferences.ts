import { useEffect } from 'react';
import { useMachine } from '@xstate/react';
import { preferencesMachine, computeEffectiveTheme } from './preferencesMachine';
import { CanvasTheme, ActiveHighlightStyle, EffectiveTheme } from './types';
import { DocumentMode } from '../../types';

export function usePreferences(documentMode: DocumentMode) {
  const [state, send] = useMachine(preferencesMachine);
  const { canvasTheme, systemIsDark, showAllCards, zenModeOverride, activeHighlightStyle } =
    state.context;

  // Listen to OS dark mode changes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = (e: MediaQueryListEvent) => {
      send({ type: 'SYSTEM_DARK_CHANGED', isDark: e.matches });
    };
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, [send]);

  // Zen Mode follows DocumentMode by default (plain -> true, agentic -> false) unless user toggled
  const zenMode = zenModeOverride !== null ? zenModeOverride : documentMode === 'plain';

  const effectiveTheme: EffectiveTheme = computeEffectiveTheme(canvasTheme, systemIsDark);

  return {
    canvasTheme,
    effectiveTheme,
    systemIsDark,
    zenMode,
    showAllCards,
    activeHighlightStyle,
    setTheme: (theme: CanvasTheme) => send({ type: 'SET_THEME', theme }),
    toggleZenMode: (enabled?: boolean) => send({ type: 'TOGGLE_ZEN_MODE', enabled }),
    resetZenMode: () => send({ type: 'RESET_ZEN_MODE' }),
    toggleShowAllCards: (showAll?: boolean) => send({ type: 'TOGGLE_SHOW_ALL_CARDS', showAll }),
    setActiveHighlightStyle: (style: ActiveHighlightStyle) =>
      send({ type: 'SET_HIGHLIGHT_STYLE', style }),
  };
}
