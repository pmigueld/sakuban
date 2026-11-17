import { useMachine } from '@xstate/react';
import { preferencesMachine, isDark } from './preferencesMachine';
import { Accent, Mode, Palette, Theme } from './types';

export function usePreferences() {
  // The machine owns storage, the DOM appearance and the OS dark-mode listener;
  // this hook only projects its context and forwards the user's choices.
  const [state, send] = useMachine(preferencesMachine);
  const { theme, mode, palette, systemIsDark, accent, readOnly } = state.context;

  return {
    theme,
    mode,
    palette,
    dark: isDark(theme, mode, systemIsDark),
    accent,
    readOnly,
    setTheme: (value: Theme) => send({ type: 'SET_THEME', theme: value }),
    setMode: (value: Mode) => send({ type: 'SET_MODE', mode: value }),
    setPalette: (value: Palette) => send({ type: 'SET_PALETTE', palette: value }),
    setAccent: (value: Accent) => send({ type: 'SET_ACCENT', accent: value }),
    setReadOnly: (value: boolean) => send({ type: 'SET_READ_ONLY', readOnly: value }),
    toggleReadOnly: () => send({ type: 'TOGGLE_READ_ONLY' }),
  };
}
