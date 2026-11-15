import { useCallback } from 'react';
import { useMachine } from '@xstate/react';
import type { ThemesSnapshot } from '../../core/theme';
import { preferencesMachine, computeEffectiveTheme } from './preferencesMachine';
import { CanvasTheme, ActiveHighlightStyle, EffectiveTheme } from './types';

export function usePreferences() {
  // The machine owns storage, the DOM theme and the OS dark-mode listener;
  // this hook only projects its context and forwards the user's choices.
  const [state, send] = useMachine(preferencesMachine);
  const { canvasTheme, systemIsDark, activeHighlightStyle, readOnly, published, takenUp } = state.context;

  const effectiveTheme: EffectiveTheme = computeEffectiveTheme(canvasTheme, systemIsDark, published);
  const loadThemes = useCallback((snapshot: ThemesSnapshot) => send({ type: 'THEMES_LOADED', snapshot }), [send]);

  return {
    canvasTheme,
    effectiveTheme,
    systemIsDark,
    activeHighlightStyle,
    readOnly,
    /** Themes published outside the page that the reader can pick. */
    published,
    /** Set when a theme chosen outside the page was just taken up. */
    takenUp,
    loadThemes,
    setTheme: (theme: CanvasTheme) => send({ type: 'SET_THEME', theme }),
    setActiveHighlightStyle: (style: ActiveHighlightStyle) =>
      send({ type: 'SET_HIGHLIGHT_STYLE', style }),
    setReadOnly: (value: boolean) => send({ type: 'SET_READ_ONLY', readOnly: value }),
    toggleReadOnly: () => send({ type: 'TOGGLE_READ_ONLY' }),
  };
}
