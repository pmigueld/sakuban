import { useEffect } from 'react';
import { useMachine } from '@xstate/react';
import { preferencesMachine, computeEffectiveTheme } from './preferencesMachine';
import { CanvasTheme, ActiveHighlightStyle, EffectiveTheme } from './types';

export function usePreferences() {
  const [state, send] = useMachine(preferencesMachine);
  const { canvasTheme, systemIsDark, activeHighlightStyle, readOnly } = state.context;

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

  const effectiveTheme: EffectiveTheme = computeEffectiveTheme(canvasTheme, systemIsDark);

  return {
    canvasTheme,
    effectiveTheme,
    systemIsDark,
    activeHighlightStyle,
    readOnly,
    setTheme: (theme: CanvasTheme) => send({ type: 'SET_THEME', theme }),
    setActiveHighlightStyle: (style: ActiveHighlightStyle) =>
      send({ type: 'SET_HIGHLIGHT_STYLE', style }),
    setReadOnly: (value: boolean) => send({ type: 'SET_READ_ONLY', readOnly: value }),
    toggleReadOnly: () => send({ type: 'TOGGLE_READ_ONLY' }),
  };
}
