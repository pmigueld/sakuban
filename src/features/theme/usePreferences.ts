import { useMachine } from '@xstate/react';
import { preferencesMachine } from './preferencesMachine';
import { Accent, Mode } from './types';
import type { Palette } from './appearance';

export function usePreferences() {
  const [state, send] = useMachine(preferencesMachine);
  const { mode, palette, accent, readOnly } = state.context;

  return {
    mode,
    palette,
    accent,
    readOnly,
    setMode: (value: Mode) => send({ type: 'SET_MODE', mode: value }),
    setPalette: (value: Palette) => send({ type: 'SET_PALETTE', palette: value }),
    setAccent: (value: Accent) => send({ type: 'SET_ACCENT', accent: value }),
    setReadOnly: (value: boolean) => send({ type: 'SET_READ_ONLY', readOnly: value }),
  };
}
