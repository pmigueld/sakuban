import { describe, it, expect, beforeEach } from 'vitest';
import { createActor } from 'xstate';
import {
  preferencesMachine,
  computeEffectiveTheme,
} from '../../features/theme/preferencesMachine';

describe('Preferences Machine & Theme Engine', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('computes effective theme correctly based on system dark mode', () => {
    // When canvasTheme is 'system'
    expect(computeEffectiveTheme('system', false)).toBe('paper');
    expect(computeEffectiveTheme('system', true)).toBe('dark');

    // Explicit themes override system dark mode
    expect(computeEffectiveTheme('ocean', false)).toBe('ocean');
    expect(computeEffectiveTheme('ocean', true)).toBe('ocean');
    expect(computeEffectiveTheme('solarized-dark', false)).toBe('solarized-dark');
    expect(computeEffectiveTheme('solarized-light', true)).toBe('solarized-light');
    expect(computeEffectiveTheme('dark', false)).toBe('dark');
    expect(computeEffectiveTheme('paper', true)).toBe('paper');
  });

  it('initializes with default preferences and transitions theme on SET_THEME', () => {
    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.canvasTheme).toBe('system');

    actor.send({ type: 'SET_THEME', theme: 'solarized-dark' });
    expect(actor.getSnapshot().context.canvasTheme).toBe('solarized-dark');
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('solarized-dark');

    actor.send({ type: 'SET_THEME', theme: 'solarized-light' });
    expect(actor.getSnapshot().context.canvasTheme).toBe('solarized-light');
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('solarized-light');

    actor.stop();
  });

  it('toggles showAllCards preference and persists to localStorage', () => {
    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.showAllCards).toBe(false);

    actor.send({ type: 'TOGGLE_SHOW_ALL_CARDS' });
    expect(actor.getSnapshot().context.showAllCards).toBe(true);
    expect(localStorage.getItem('sakuban_show_all_cards')).toBe('true');

    actor.send({ type: 'TOGGLE_SHOW_ALL_CARDS', showAll: false });
    expect(actor.getSnapshot().context.showAllCards).toBe(false);
    expect(localStorage.getItem('sakuban_show_all_cards')).toBe('false');

    actor.stop();
  });

  it('updates active highlight style and persists', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'emerald' });
    expect(actor.getSnapshot().context.activeHighlightStyle).toBe('emerald');
    expect(localStorage.getItem('sakuban_active_highlight_style')).toBe('emerald');

    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'violet' });
    expect(actor.getSnapshot().context.activeHighlightStyle).toBe('violet');

    actor.stop();
  });

  it('handles zen mode overrides and resets', () => {
    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.zenModeOverride).toBeNull();

    actor.send({ type: 'TOGGLE_ZEN_MODE', enabled: true });
    expect(actor.getSnapshot().context.zenModeOverride).toBe(true);

    actor.send({ type: 'RESET_ZEN_MODE' });
    expect(actor.getSnapshot().context.zenModeOverride).toBeNull();

    actor.stop();
  });
});
