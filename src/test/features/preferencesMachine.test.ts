import { describe, it, expect, beforeEach, afterEach, vi } from 'bun:test';
import { createActor } from 'xstate';
import { preferencesMachine, isDark } from '../../features/theme/preferencesMachine';
import { restoreStorageSpies, spyOnStorage } from '../mocks';

type ChangeListener = (event: MediaQueryListEvent) => void;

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

describe('Preferences Machine & Appearance', () => {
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
    restoreStorageSpies();
    const root = document.documentElement;
    root.className = '';
    root.removeAttribute('data-accent');
    root.style.colorScheme = '';
    document.querySelector('meta[name="theme-color"]')?.remove();
  });

  it('is dark in dark mode, or in auto mode while the system is dark', () => {
    expect(isDark('light', true)).toBe(false);
    expect(isDark('dark', false)).toBe(true);
    expect(isDark('system', true)).toBe(true);
    expect(isDark('system', false)).toBe(false);
  });

  it('starts on auto, neutral, blue and not read-only when nothing is stored', () => {
    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context).toMatchObject({ mode: 'system', palette: 'neutral', accent: 'blue', readOnly: false });
    expect(rootClasses()).toEqual([]);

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
    expect(rootClasses()).toEqual([]);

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
    expect(rootClasses()).toEqual([`palette-${palette}`]);
    expect(themeColor()).toBe(light);

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(rootClasses()).toEqual(['dark', `palette-${palette}`]);
    expect(themeColor()).toBe(dark);

    actor.stop();
  });

  it("removes the previous palette's class when the palette changes", () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette: 'catppuccin' });
    actor.send({ type: 'SET_PALETTE', palette: 'solarized' });
    expect(rootClasses()).toEqual(['palette-solarized']);

    actor.send({ type: 'SET_PALETTE', palette: 'neutral' });
    expect(rootClasses()).toEqual([]);

    actor.stop();
  });

  it('keeps the chosen palette when the mode changes', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette: 'solarized' });
    actor.send({ type: 'SET_MODE', mode: 'dark' });

    expect(actor.getSnapshot().context.palette).toBe('solarized');
    expect(rootClasses()).toEqual(['dark', 'palette-solarized']);

    actor.stop();
  });

  it('reads a stored palette at start without writing anything back', () => {
    localStorage.setItem('sakuban_palette', 'catppuccin');
    const setItem = spyOnStorage(localStorage, 'setItem');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('catppuccin');
    expect(rootClasses()).toEqual(['palette-catppuccin']);
    expect(setItem).not.toHaveBeenCalled();

    actor.stop();
  });

  it('reads an unknown stored palette as neutral', () => {
    localStorage.setItem('sakuban_palette', 'gruvbox');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.palette).toBe('neutral');
    expect(rootClasses()).toEqual([]);

    actor.stop();
  });

  it.each([
    ['solarized-dark', 'solarized', 'dark'],
    ['solarized-light', 'solarized', 'light'],
    ['paper', 'neutral', 'light'],
  ] as const)('carries an old canvas theme of %s over as palette %s in %s mode', (legacy, palette, mode) => {
    localStorage.setItem('sakuban_canvas_theme', legacy);

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ palette, mode });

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

    expect(actor.getSnapshot().context).toMatchObject({ palette: 'neutral', mode: 'dark' });
    expect(rootClasses()).toEqual(['dark']);

    actor.stop();
  });

  it('saves a palette carried over from the old theme when the reader chooses one', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-light');

    const actor = createActor(preferencesMachine).start();
    expect(localStorage.getItem('sakuban_palette')).toBeNull();

    actor.send({ type: 'SET_PALETTE', palette: 'neutral' });
    expect(localStorage.getItem('sakuban_palette')).toBe('neutral');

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

  it('paints light: no dark class, light scheme, accent and the light theme-color', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_ACCENT', accent: 'amber' });
    actor.send({ type: 'SET_MODE', mode: 'light' });

    const root = document.documentElement;
    expect(rootClasses()).toEqual([]);
    expect(root.style.colorScheme).toBe('light');
    expect(root.dataset.accent).toBe('amber');
    expect(themeColor()).toBe('#fbfbfc');

    actor.stop();
  });

  it('paints dark: dark class, dark scheme and the dark theme-color', () => {
    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_MODE', mode: 'dark' });

    const root = document.documentElement;
    expect(rootClasses()).toEqual(['dark']);
    expect(root.style.colorScheme).toBe('dark');
    expect(root.dataset.accent).toBe('blue');
    expect(themeColor()).toBe('#0d0e11');

    actor.stop();
  });

  it('loads a stored retro theme as modern, with its mode, palette, accent and read-only', () => {
    localStorage.setItem('sakuban_theme', 'retro');
    localStorage.setItem('sakuban_mode', 'dark');
    localStorage.setItem('sakuban_active_highlight_style', 'violet');
    localStorage.setItem('sakuban_read_only', 'true');

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(actor.getSnapshot().status).toBe('active');
    expect(context).toMatchObject({ mode: 'dark', palette: 'neutral', accent: 'violet', readOnly: true });
    expect(rootClasses()).toEqual(['dark']);
    expect(themeColor()).toBe('#0d0e11');
    expect(localStorage.getItem('sakuban_theme')).toBe('retro');

    actor.stop();
  });

  it('loads a stored retro theme with no saved mode on the defaults', () => {
    localStorage.setItem('sakuban_theme', 'retro');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ mode: 'system', palette: 'neutral' });
    expect(rootClasses()).toEqual([]);
    expect(themeColor()).toBe('#fbfbfc');

    actor.stop();
  });

  it('follows the system into dark even when a retro theme was stored', () => {
    fakeMatchMedia = installMatchMedia();
    localStorage.setItem('sakuban_theme', 'retro');
    const actor = createActor(preferencesMachine).start();

    fakeMatchMedia.fireChange(true);

    expect(actor.getSnapshot().context.systemIsDark).toBe(true);
    expect(rootClasses()).toEqual(['dark']);
    expect(document.documentElement.style.colorScheme).toBe('dark');

    actor.stop();
  });

  it('ignores a stored theme key beside an old canvas theme', () => {
    localStorage.setItem('sakuban_theme', 'modern');
    localStorage.setItem('sakuban_canvas_theme', 'dark');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.mode).toBe('dark');

    actor.stop();
  });

  it('follows a system change in auto mode without persisting it', () => {
    fakeMatchMedia = installMatchMedia();
    const setItem = spyOnStorage(localStorage, 'setItem');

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
  ] as const)('migrates an old canvas theme of %s to mode %s', (legacy, mode) => {
    localStorage.setItem('sakuban_canvas_theme', legacy);

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context.mode).toBe(mode);

    actor.stop();
  });

  it('prefers a stored mode over the old canvas theme', () => {
    localStorage.setItem('sakuban_canvas_theme', 'paper');
    localStorage.setItem('sakuban_mode', 'dark');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ mode: 'dark' });

    actor.stop();
  });

  it('reads the saved preferences without writing anything back', () => {
    localStorage.setItem('sakuban_canvas_theme', 'solarized-dark');
    const setItem = spyOnStorage(localStorage, 'setItem');

    const actor = createActor(preferencesMachine).start();

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('solarized-dark');
    expect(localStorage.getItem('sakuban_theme')).toBeNull();
    expect(localStorage.getItem('sakuban_mode')).toBeNull();

    actor.stop();
  });

  it('falls back to defaults for stored values it does not know', () => {
    localStorage.setItem('sakuban_theme', 'neon');
    localStorage.setItem('sakuban_mode', 'sepia');
    localStorage.setItem('sakuban_active_highlight_style', 'chartreuse');
    localStorage.setItem('sakuban_canvas_theme', 'neon');

    const actor = createActor(preferencesMachine).start();

    expect(actor.getSnapshot().context).toMatchObject({ mode: 'system', accent: 'blue' });

    actor.stop();
  });

  it('starts with defaults when reading storage throws', () => {
    spyOnStorage(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });

    const actor = createActor(preferencesMachine).start();
    const { context } = actor.getSnapshot();

    expect(context).toMatchObject({ mode: 'system', palette: 'neutral', accent: 'blue', readOnly: false });

    actor.stop();
  });

  it('keeps accepting changes when writing storage throws', () => {
    spyOnStorage(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    const actor = createActor(preferencesMachine).start();

    actor.send({ type: 'SET_PALETTE', palette: 'catppuccin' });
    expect(actor.getSnapshot().context.palette).toBe('catppuccin');

    actor.send({ type: 'SET_MODE', mode: 'dark' });
    expect(actor.getSnapshot().context.mode).toBe('dark');

    actor.send({ type: 'SET_ACCENT', accent: 'emerald' });
    expect(actor.getSnapshot().context.accent).toBe('emerald');

    actor.send({ type: 'TOGGLE_READ_ONLY' });
    expect(actor.getSnapshot().context.readOnly).toBe(true);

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

  it('writes only what an event changes', () => {
    const setItem = spyOnStorage(localStorage, 'setItem');

    const actor = createActor(preferencesMachine).start();
    expect(setItem).not.toHaveBeenCalled();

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
    expect(isDark(context.mode, context.systemIsDark)).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    actor.stop();
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
    expect(media.listeners.size).toBe(0);
  });

  it('does not throw when the browser has no matchMedia', () => {
    const withMedia = window as unknown as { matchMedia: unknown };
    const original = withMedia.matchMedia;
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
