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

  // Theme classes live on <html> so dialogs, menus and toasts (rendered in portals) match.
  useEffect(() => {
    applyThemeClasses(document.documentElement, effectiveTheme, activeHighlightStyle);
  }, [effectiveTheme, activeHighlightStyle]);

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

export const DARK_THEMES: readonly EffectiveTheme[] = ['dark', 'solarized-dark'];

export function applyThemeClasses(el: HTMLElement, theme: EffectiveTheme, highlight: ActiveHighlightStyle) {
  for (const cls of [...el.classList]) {
    if (cls.startsWith('theme-') || cls.startsWith('accent-') || cls === 'dark') el.classList.remove(cls);
  }
  el.classList.add(`theme-${theme}`, `accent-${highlight}`);
  if (DARK_THEMES.includes(theme)) el.classList.add('dark');
  el.style.colorScheme = DARK_THEMES.includes(theme) ? 'dark' : 'light';
}
