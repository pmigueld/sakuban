import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createActor } from 'xstate';
import {
  preferencesMachine,
  computeEffectiveTheme,
} from '../../features/theme/preferencesMachine';

type ChangeListener = (event: MediaQueryListEvent) => void;

/**
 * A stand-in for window.matchMedia that records who subscribed and lets a test
 * fire the OS change the machine is supposed to notice by itself.
 */
function installMatchMedia() {
  const listeners = new Set<ChangeListener>();
  const addEventListener = vi.fn((type: string, listener: ChangeListener) => {
    if (type === 'change') listeners.add(listener);
  });
  const removeEventListener = vi.fn((type: string, listener: ChangeListener) => {
    if (type === 'change') listeners.delete(listener);
  });
  const media = {
    matches: false,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener,
    removeEventListener,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  };

  const original = window.matchMedia;
  window.matchMedia = vi.fn(() => media) as unknown as typeof window.matchMedia;

  return {
    addEventListener,
    removeEventListener,
    listeners,
    fireChange(isDark: boolean) {
      media.matches = isDark;
      for (const listener of listeners) listener({ matches: isDark } as MediaQueryListEvent);
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

let fakeMatchMedia: ReturnType<typeof installMatchMedia> | null = null;

describe('Preferences Machine & Theme Engine', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    fakeMatchMedia?.restore();
    fakeMatchMedia = null;
    vi.restoreAllMocks();
    document.documentElement.className = '';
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

  it('updates active highlight style and persists', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'emerald' });
    expect(actor.getSnapshot().context.activeHighlightStyle).toBe('emerald');
    expect(localStorage.getItem('sakuban_active_highlight_style')).toBe('emerald');

    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'violet' });
    expect(actor.getSnapshot().context.activeHighlightStyle).toBe('violet');

    actor.stop();
  });

  it('toggles readOnly mode and persists to localStorage', () => {
    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.readOnly).toBe(false);

    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(actor.getSnapshot().context.readOnly).toBe(true);
    expect(localStorage.getItem('sakuban_read_only')).toBe('true');

    actor.send({ type: 'SET_READ_ONLY', readOnly: false });
    expect(actor.getSnapshot().context.readOnly).toBe(false);
    expect(localStorage.getItem('sakuban_read_only')).toBe('false');

    actor.stop();
  });

  it('starts with defaults when reading storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context.canvasTheme).toBe('system');
    expect(context.activeHighlightStyle).toBe('blue');
    expect(context.readOnly).toBe(false);

    actor.stop();
  });

  it('keeps accepting changes when writing storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_THEME', theme: 'ocean' });
    expect(actor.getSnapshot().context.canvasTheme).toBe('ocean');

    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'emerald' });
    expect(actor.getSnapshot().context.activeHighlightStyle).toBe('emerald');

    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(actor.getSnapshot().context.readOnly).toBe(true);

    // A failed write must not stop the machine.
    expect(actor.getSnapshot().status).toBe('active');

    actor.stop();
  });

  it('reads stored preferences on start', () => {
    localStorage.setItem('sakuban_canvas_theme', 'ocean');
    localStorage.setItem('sakuban_active_highlight_style', 'amber');
    localStorage.setItem('sakuban_read_only', 'true');

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context.canvasTheme).toBe('ocean');
    expect(context.activeHighlightStyle).toBe('amber');
    expect(context.readOnly).toBe(true);

    actor.stop();
  });

  it('falls back to the default for a stored value it does not know', () => {
    localStorage.setItem('sakuban_canvas_theme', 'neon');
    localStorage.setItem('sakuban_active_highlight_style', 'chartreuse');

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context.canvasTheme).toBe('system');
    expect(context.activeHighlightStyle).toBe('blue');

    actor.stop();
  });

  it('writes only the key an event changes', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const actor = createActor(preferencesMachine).start();
    // Starting reads storage; it has nothing to write back.
    expect(setItem).not.toHaveBeenCalled();

    actor.send({ type: 'SET_THEME', theme: 'ocean' });
    expect(setItem.mock.calls).toEqual([['sakuban_canvas_theme', 'ocean']]);

    setItem.mockClear();
    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'violet' });
    expect(setItem.mock.calls).toEqual([['sakuban_active_highlight_style', 'violet']]);

    setItem.mockClear();
    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(setItem.mock.calls).toEqual([['sakuban_read_only', 'true']]);

    setItem.mockClear();
    actor.send({ type: 'SYSTEM_DARK_CHANGED', isDark: true });
    expect(setItem).not.toHaveBeenCalled();

    actor.stop();
  });

  it('applies the theme to the document', () => {
    const actor = createActor(preferencesMachine).start();
    const root = document.documentElement;

    actor.send({ type: 'SET_THEME', theme: 'solarized-dark' });
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.classList.contains('theme-solarized-dark')).toBe(true);

    actor.send({ type: 'SET_THEME', theme: 'paper' });
    expect(root.classList.contains('theme-paper')).toBe(true);
    expect(root.classList.contains('dark')).toBe(false);

    actor.stop();
  });

  it('follows the operating system dark mode on its own', () => {
    fakeMatchMedia = installMatchMedia();
    const media = fakeMatchMedia;

    const actor = createActor(preferencesMachine).start();
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    expect(actor.getSnapshot().context.systemIsDark).toBe(false);
    expect(media.addEventListener).toHaveBeenCalledTimes(1);

    media.fireChange(true);

    const { context } = actor.getSnapshot();
    expect(context.systemIsDark).toBe(true);
    expect(computeEffectiveTheme(context.canvasTheme, context.systemIsDark)).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    actor.stop();
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
    expect(media.listeners.size).toBe(0);
  });

  it('does not throw when the browser has no matchMedia', () => {
    const withMedia = window as unknown as { matchMedia: unknown };
    const original = withMedia.matchMedia;
    // The setup polyfill cannot be deleted, so blank it out instead.
    withMedia.matchMedia = undefined;

    try {
      const actor = createActor(preferencesMachine).start();
      expect(actor.getSnapshot().context.systemIsDark).toBe(false);

      actor.send({ type: 'SET_THEME', theme: 'dark' });
      expect(document.documentElement.classList.contains('dark')).toBe(true);

      actor.stop();
    } finally {
      withMedia.matchMedia = original;
    }
  });
});
