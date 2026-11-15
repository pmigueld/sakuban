import { useMachine } from '@xstate/react';
import { preferencesMachine, computeEffectiveTheme } from './preferencesMachine';
import { CanvasTheme, ActiveHighlightStyle, EffectiveTheme } from './types';

export function usePreferences() {
  // The machine owns storage, the DOM theme and the OS dark-mode listener;
  // this hook only projects its context and forwards the user's choices.
  const [state, send] = useMachine(preferencesMachine);
  const { canvasTheme, systemIsDark, activeHighlightStyle, readOnly } = state.context;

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
