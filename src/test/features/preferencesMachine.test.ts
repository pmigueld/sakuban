import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createActor } from 'xstate';
import { preferencesMachine, isDark } from '../../features/theme/preferencesMachine';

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

function rootClasses(): string[] {
  return Array.from(document.documentElement.classList).sort();
}

function themeColor(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content ?? '';
}

describe('Preferences Machine & Theme Engine', () => {
  beforeEach(() => {
    localStorage.clear();
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#000000';
    document.head.append(meta);
  });

  afterEach(() => {
    fakeMatchMedia?.restore();
    fakeMatchMedia = null;
    vi.restoreAllMocks();
    const root = document.documentElement;
    root.className = '';
    root.removeAttribute('data-accent');
    root.style.colorScheme = '';
    document.querySelector('meta[name="theme-color"]')?.remove();
  });

  it('is dark only for modern in dark mode, or modern in auto mode while the system is dark', () => {
    expect(isDark('modern', 'light', true)).toBe(false);
    expect(isDark('modern', 'dark', false)).toBe(true);
    expect(isDark('modern', 'system', true)).toBe(true);
    expect(isDark('modern', 'system', false)).toBe(false);

    // Retro is a light desk whatever the system or the mode says.
    expect(isDark('retro', 'dark', true)).toBe(false);
    expect(isDark('retro', 'system', true)).toBe(false);
  });

  it('starts on modern, auto, blue and not read-only when nothing is stored', () => {
    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context).toMatchObject({ theme: 'modern', mode: 'system', accent: 'blue', readOnly: false });

    actor.stop();
  });

  it('updates the theme on SET_THEME and persists it', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_THEME', theme: 'retro' });
    expect(actor.getSnapshot().context.theme).toBe('retro');
    expect(localStorage.getItem('sakuban_theme')).toBe('retro');
    expect(rootClasses()).toEqual(['theme-retro']);

    actor.send({ type: 'SET_THEME', theme: 'modern' });
    expect(actor.getSnapshot().context.theme).toBe('modern');
    expect(localStorage.getItem('sakuban_theme')).toBe('modern');
    expect(rootClasses()).toEqual(['theme-modern']);

    actor.stop();
  });

  it('updates the mode on SET_MODE and persists it', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(actor.getSnapshot().context.mode).toBe('dark');
    expect(localStorage.getItem('sakuban_mode')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    actor.send({ type: 'SET_MODE', mode: 'light' });
    expect(actor.getSnapshot().context.mode).toBe('light');
    expect(localStorage.getItem('sakuban_mode')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    actor.stop();
  });

  it('starts on neutral colours when nothing is stored, with no palette class', () => {
    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('neutral');
    expect(rootClasses()).toEqual(['theme-modern']);

    actor.stop();
  });

  it.each([
    ['catppuccin', '#e6e9ef', '#181825'],
    ['solarized', '#f5eedb', '#00242d'],
  ] as const)('paints the %s palette in light and dark, and saves it', (palette, light, dark) => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette });
    expect(actor.getSnapshot().context.palette).toBe(palette);
    expect(localStorage.getItem('sakuban_palette')).toBe(palette);
    expect(rootClasses()).toEqual([`palette-${palette}`, 'theme-modern']);
    expect(themeColor()).toBe(light);

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(rootClasses()).toEqual(['dark', `palette-${palette}`, 'theme-modern']);
    expect(themeColor()).toBe(dark);

    actor.stop();
  });

  it("removes the previous palette's class when the palette changes", () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette: 'catppuccin' });
    actor.send({ type: 'SET_PALETTE', palette: 'solarized' });
    expect(rootClasses()).toEqual(['palette-solarized', 'theme-modern']);

    actor.send({ type: 'SET_PALETTE', palette: 'neutral' });
    expect(rootClasses()).toEqual(['theme-modern']);

    actor.stop();
  });

  it('keeps the chosen palette out of retro, and brings it back with modern', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette: 'solarized' });
    actor.send({ type: 'SET_MODE', mode: 'dark' });
    actor.send({ type: 'SET_THEME', theme: 'retro' });

    expect(actor.getSnapshot().context.palette).toBe('solarized');
    expect(rootClasses()).toEqual(['theme-retro']);
    expect(themeColor()).toBe('#cfd2d7');

    actor.send({ type: 'SET_THEME', theme: 'modern' });
    expect(rootClasses()).toEqual(['dark', 'palette-solarized', 'theme-modern']);

    actor.stop();
  });

  it('reads a stored palette at start without writing anything back', () => {
    localStorage.setItem('sakuban_palette', 'catppuccin');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('catppuccin');
    expect(rootClasses()).toEqual(['palette-catppuccin', 'theme-modern']);
    expect(setItem).not.toHaveBeenCalled();

    actor.stop();
  });

  it('reads an unknown stored palette as neutral', () => {
    localStorage.setItem('sakuban_palette', 'gruvbox');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('neutral');
    expect(rootClasses()).toEqual(['theme-modern']);

    actor.stop();
  });

  it.each([
    ['solarized-dark', 'solarized', 'dark'],
    ['solarized-light', 'solarized', 'light'],
    ['paper', 'neutral', 'light'],
  ] as const)('carries an old canvas theme of %s over as palette %s in %s mode', (legacy, palette, mode) => {
    localStorage.setItem('sakuban_canvas_theme', legacy);

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ theme: 'modern', palette, mode });

    actor.stop();
  });

  it('prefers a stored palette over the old canvas theme', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-dark');
    localStorage.setItem('sakuban_palette', 'catppuccin');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('catppuccin');

    actor.stop();
  });

  it('reads an unknown stored palette as neutral even beside an old Solarized theme', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-dark');
    localStorage.setItem('sakuban_palette', 'gruvbox');

    const actor = createActor(preferencesMachine).start();

    // The old theme still says dark; it no longer says which colours.
    expect(actor.getSnapshot().context).toMatchObject({ palette: 'neutral', mode: 'dark' });
    expect(rootClasses()).toEqual(['dark', 'theme-modern']);

    actor.stop();
  });

  it('saves a palette carried over from the old theme when a theme is chosen', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-light');

    const actor = createActor(preferencesMachine).start();
    expect(localStorage.getItem('sakuban_palette')).toBeNull();

    actor.send({ type: 'SET_THEME', theme: 'modern' });
    expect(localStorage.getItem('sakuban_palette')).toBe('solarized');

    actor.stop();
  });

  it('updates the accent on SET_ACCENT, persists it and sets data-accent', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_ACCENT', accent: 'emerald' });
    expect(actor.getSnapshot().context.accent).toBe('emerald');
    expect(localStorage.getItem('sakuban_active_highlight_style')).toBe('emerald');
    expect(document.documentElement.dataset.accent).toBe('emerald');

    actor.send({ type: 'SET_ACCENT', accent: 'violet' });
    expect(actor.getSnapshot().context.accent).toBe('violet');
    expect(document.documentElement.dataset.accent).toBe('violet');

    actor.stop();
  });

  it('paints modern light: theme class, light scheme, accent and the light theme-color', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_ACCENT', accent: 'amber' });
    actor.send({ type: 'SET_MODE', mode: 'light' });

    const root = document.documentElement;
    expect(rootClasses()).toEqual(['theme-modern']);
    expect(root.style.colorScheme).toBe('light');
    expect(root.dataset.accent).toBe('amber');
    expect(themeColor()).toBe('#fbfbfc');

    actor.stop();
  });

  it('paints modern dark: dark class, dark scheme and the dark theme-color', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_MODE', mode: 'dark' });

    const root = document.documentElement;
    expect(rootClasses()).toEqual(['dark', 'theme-modern']);
    expect(root.style.colorScheme).toBe('dark');
    expect(root.dataset.accent).toBe('blue');
    expect(themeColor()).toBe('#0d0e11');

    actor.stop();
  });

  it('paints retro as a light desk with its own theme-color', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_THEME', theme: 'retro' });

    const root = document.documentElement;
    expect(rootClasses()).toEqual(['theme-retro']);
    expect(root.style.colorScheme).toBe('light');
    expect(root.dataset.accent).toBe('blue');
    expect(themeColor()).toBe('#cfd2d7');

    actor.stop();
  });

  it('keeps retro light when the system is dark', () => {
    fakeMatchMedia = installMatchMedia();
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_THEME', theme: 'retro' });
    fakeMatchMedia.fireChange(true);

    expect(actor.getSnapshot().context.systemIsDark).toBe(true);
    expect(rootClasses()).toEqual(['theme-retro']);
    expect(document.documentElement.style.colorScheme).toBe('light');

    actor.stop();
  });

  it('keeps retro light when the mode is dark', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    actor.send({ type: 'SET_THEME', theme: 'retro' });

    expect(actor.getSnapshot().context.mode).toBe('dark');
    expect(rootClasses()).toEqual(['theme-retro']);
    expect(themeColor()).toBe('#cfd2d7');

    actor.stop();
  });

  it('follows a system change in auto mode without persisting it', () => {
    fakeMatchMedia = installMatchMedia();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const actor = createActor(preferencesMachine).start();
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    fakeMatchMedia.fireChange(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(themeColor()).toBe('#0d0e11');
    expect(setItem).not.toHaveBeenCalled();

    fakeMatchMedia.fireChange(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    actor.stop();
  });

  it('ignores a system change while the mode is pinned', () => {
    fakeMatchMedia = installMatchMedia();

    const actor = createActor(preferencesMachine).start();
    actor.send({ type: 'SET_MODE', mode: 'light' });

    fakeMatchMedia.fireChange(true);
    expect(actor.getSnapshot().context.systemIsDark).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    actor.stop();
  });

  it.each([
    ['dark', 'dark'],
    ['solarized-dark', 'dark'],
    ['paper', 'light'],
    ['solarized-light', 'light'],
    ['ocean', 'light'],
    ['system', 'system'],
  ])('migrates an old canvas theme of %s to modern with mode %s', (legacy, mode) => {
    localStorage.setItem('sakuban_canvas_theme', legacy);

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ theme: 'modern', mode });

    actor.stop();
  });

  it('prefers a stored mode over the old canvas theme', () => {
    localStorage.setItem('sakuban_canvas_theme', 'paper');
    localStorage.setItem('sakuban_mode', 'dark');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ theme: 'modern', mode: 'dark' });

    actor.stop();
  });

  it('reads the saved theme and mode without writing anything back', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-dark');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const actor = createActor(preferencesMachine).start();

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('solarized-dark');
    expect(localStorage.getItem('sakuban_theme')).toBeNull();
    expect(localStorage.getItem('sakuban_mode')).toBeNull();

    actor.stop();
  });

  it('keeps a carried-over dark mode once the reader has chosen a theme', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-dark');

    const first = createActor(preferencesMachine).start();
    first.send({ type: 'SET_THEME', theme: 'retro' });
    first.send({ type: 'SET_THEME', theme: 'modern' });
    first.stop();

    const second = createActor(preferencesMachine).start();
    expect(second.getSnapshot().context).toMatchObject({ theme: 'modern', mode: 'dark', palette: 'solarized' });
    expect(rootClasses()).toEqual(['dark', 'palette-solarized', 'theme-modern']);
    second.stop();
  });

  it('reads a saved retro theme with its saved mode', () => {
    localStorage.setItem('sakuban_theme', 'retro');
    localStorage.setItem('sakuban_mode', 'dark');
    localStorage.setItem('sakuban_active_highlight_style', 'violet');
    localStorage.setItem('sakuban_read_only', 'true');

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context).toMatchObject({ theme: 'retro', mode: 'dark', accent: 'violet', readOnly: true });
    expect(rootClasses()).toEqual(['theme-retro']);
    expect(document.documentElement.dataset.accent).toBe('violet');

    actor.stop();
  });

  it('falls back to auto mode when a saved theme has no saved mode', () => {
    localStorage.setItem('sakuban_theme', 'modern');
    localStorage.setItem('sakuban_canvas_theme', 'dark');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.mode).toBe('system');

    actor.stop();
  });

  it('falls back to defaults for stored values it does not know', () => {
    localStorage.setItem('sakuban_theme', 'neon');
    localStorage.setItem('sakuban_mode', 'sepia');
    localStorage.setItem('sakuban_active_highlight_style', 'chartreuse');
    localStorage.setItem('sakuban_canvas_theme', 'neon');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ theme: 'modern', mode: 'system', accent: 'blue' });

    actor.stop();
  });

  it('starts with defaults when reading storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context).toMatchObject({ theme: 'modern', mode: 'system', accent: 'blue', readOnly: false });

    actor.stop();
  });

  it('keeps accepting changes when writing storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_THEME', theme: 'retro' });
    expect(actor.getSnapshot().context.theme).toBe('retro');

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(actor.getSnapshot().context.mode).toBe('dark');

    actor.send({ type: 'SET_ACCENT', accent: 'emerald' });
    expect(actor.getSnapshot().context.accent).toBe('emerald');

    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(actor.getSnapshot().context.readOnly).toBe(true);

    // A failed write must not stop the machine.
    expect(actor.getSnapshot().status).toBe('active');

    actor.stop();
  });

  it('toggles and sets readOnly and persists it', () => {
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

  it('removes the classes of the old five themes when a new one is painted', () => {
    const root = document.documentElement;
    root.classList.add('theme-ocean', 'theme-solarized-dark', 'dark');

    const actor = createActor(preferencesMachine).start();

    expect(rootClasses()).toEqual(['theme-modern']);

    actor.stop();
  });

  it('writes only what an event changes, and the mode and palette along with a theme', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const actor = createActor(preferencesMachine).start();
    // Starting reads storage; it has nothing to write back.
    expect(setItem).not.toHaveBeenCalled();

    actor.send({ type: 'SET_THEME', theme: 'retro' });
    expect(setItem.mock.calls).toEqual([
      ['sakuban_theme', 'retro'],
      ['sakuban_mode', 'system'],
      ['sakuban_palette', 'neutral'],
    ]);

    setItem.mockClear();
    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(setItem.mock.calls).toEqual([['sakuban_mode', 'dark']]);

    setItem.mockClear();
    actor.send({ type: 'SET_PALETTE', palette: 'catppuccin' });
    expect(setItem.mock.calls).toEqual([['sakuban_palette', 'catppuccin']]);

    setItem.mockClear();
    actor.send({ type: 'SET_ACCENT', accent: 'violet' });
    expect(setItem.mock.calls).toEqual([['sakuban_active_highlight_style', 'violet']]);

    setItem.mockClear();
    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(setItem.mock.calls).toEqual([['sakuban_read_only', 'true']]);

    setItem.mockClear();
    actor.send({ type: 'SYSTEM_DARK_CHANGED', isDark: true });
    expect(setItem).not.toHaveBeenCalled();

    actor.stop();
  });

  it('follows the operating system dark mode on its own', () => {
    fakeMatchMedia = installMatchMedia();
    const media = fakeMatchMedia;

    const actor = createActor(preferencesMachine).start();
    expect(actor.getSnapshot().context.mode).toBe('system');
    expect(actor.getSnapshot().context.systemIsDark).toBe(false);
    expect(media.addEventListener).toHaveBeenCalledTimes(1);

    media.fireChange(true);

    const { context } = actor.getSnapshot();
    expect(context.systemIsDark).toBe(true);
    expect(isDark(context.theme, context.mode, context.systemIsDark)).toBe(true);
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

      actor.send({ type: 'SET_MODE', mode: 'dark' });
      expect(document.documentElement.classList.contains('dark')).toBe(true);

      actor.stop();
    } finally {
      withMedia.matchMedia = original;
    }
  });
});
