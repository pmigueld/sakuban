import fc from 'fast-check';
import { createActor } from 'xstate';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { isDark, preferencesMachine, type PreferencesContext, type PreferencesEvent } from '../../features/theme/preferencesMachine';
import { themeColor } from '../../features/theme/themeConstants';
import {
  ACCENTS,
  MODES,
  PALETTES,
  STORAGE_KEYS,
  THEMES,
  arbitraryAppearanceEvents,
  arbitraryEvents,
  arbitraryStored,
  clearStored,
  putStored,
  type Stored,
} from './bugs-theme-arbitraries';

type ChangeListener = (event: MediaQueryListEvent) => void;

function installMatchMedia(initial: boolean) {
  const listeners = new Set<ChangeListener>();
  const media = {
    matches: initial,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener(type: string, listener: ChangeListener) {
      if (type === 'change') listeners.add(listener);
    },
    removeEventListener(type: string, listener: ChangeListener) {
      if (type === 'change') listeners.delete(listener);
    },
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };

  const original = window.matchMedia;
  window.matchMedia = (() => media) as unknown as typeof window.matchMedia;
  return {
    listeners,
    fire(isDarkNow: boolean) {
      media.matches = isDarkNow;
      for (const listener of [...listeners]) listener({ matches: isDarkNow } as MediaQueryListEvent);
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

const known = <T extends string>(values: readonly T[], value: string | null): T | null => values.find((entry) => entry === value) ?? null;

function modeFromLegacy(legacy: string | null): 'system' | 'light' | 'dark' {
  if (legacy === 'dark' || legacy === 'solarized-dark') return 'dark';
  if (legacy === 'paper' || legacy === 'solarized-light' || legacy === 'ocean') return 'light';
  return 'system';
}

function paletteFromLegacy(legacy: string | null): 'neutral' | 'solarized' {
  return legacy === 'solarized-dark' || legacy === 'solarized-light' ? 'solarized' : 'neutral';
}

function expectedStart(stored: Stored) {
  const theme = known(THEMES, stored.theme);
  const mode = known(MODES, stored.mode);
  const palette = known(PALETTES, stored.palette);
  const accent = known(ACCENTS, stored.accent);
  return {
    theme: theme ?? 'modern',
    mode: mode ?? (theme ? 'system' : modeFromLegacy(stored.legacy)),
    palette: palette ?? (theme || stored.palette !== null ? 'neutral' : paletteFromLegacy(stored.legacy)),
    accent: accent ?? 'blue',
    readOnly: stored.readOnly === 'true',
  };
}

const KEY_FIELDS: Record<string, keyof Stored> = {
  sakuban_theme: 'theme',
  sakuban_mode: 'mode',
  sakuban_palette: 'palette',
  sakuban_active_highlight_style: 'accent',
  sakuban_read_only: 'readOnly',
  sakuban_canvas_theme: 'legacy',
};

function expectedClasses(context: PreferencesContext): string[] {
  const dark = isDark(context.theme, context.mode, context.systemIsDark);
  const classes = [`theme-${context.theme}`];
  if (context.theme === 'modern' && context.palette !== 'neutral') classes.push(`palette-${context.palette}`);
  if (dark) classes.push('dark');
  return classes.sort();
}

function rootClasses(): string[] {
  return Array.from(document.documentElement.classList).sort();
}

function changedKeys(event: PreferencesEvent): string[] {
  switch (event.type) {
    case 'SET_THEME':
      return ['sakuban_theme', 'sakuban_mode', 'sakuban_palette'];
    case 'SET_MODE':
      return ['sakuban_mode'];
    case 'SET_PALETTE':
      return ['sakuban_palette'];
    case 'SET_ACCENT':
      return ['sakuban_active_highlight_style'];
    case 'SET_READ_ONLY':
    case 'TOGGLE_READ_ONLY':
      return ['sakuban_read_only'];
    case 'SYSTEM_DARK_CHANGED':
      return [];
  }
}

function valueOf(context: PreferencesContext, key: string): string {
  switch (key) {
    case 'sakuban_theme':
      return context.theme;
    case 'sakuban_mode':
      return context.mode;
    case 'sakuban_palette':
      return context.palette;
    case 'sakuban_active_highlight_style':
      return context.accent;
    default:
      return String(context.readOnly);
  }
}

let meta: HTMLMetaElement | null = null;

beforeEach(() => {
  localStorage.clear();
  meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = '#000000';
  document.head.append(meta);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearStored();
  meta?.remove();
  meta = null;
  const root = document.documentElement;
  root.className = '';
  root.removeAttribute('data-accent');
  root.style.colorScheme = '';
});

describe('make the preferences machine survive broken storage and own the system theme (ef29de9)', () => {
  test('starts on the defaults whatever storage refuses to be read', () => {
    fc.assert(
      fc.property(arbitraryStored, fc.subarray(STORAGE_KEYS), (stored, unreadable) => {
        localStorage.clear();
        putStored(stored);
        const unreadableKeys = new Set(unreadable);
        const original = Storage.prototype.getItem;
        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
          if (unreadableKeys.has(key)) throw new Error('storage is blocked');
          return original.call(this, key);
        });
        const readable: Stored = { ...stored };
        for (const key of unreadable) readable[KEY_FIELDS[key]] = null;
        try {
          const actor = createActor(preferencesMachine).start();
          const context = actor.getSnapshot().context;
          expect(actor.getSnapshot().status).toBe('active');
          expect(context).toMatchObject(expectedStart(readable));
          expect(rootClasses()).toEqual(expectedClasses(context));
          actor.stop();
        } finally {
          getItem.mockRestore();
        }
      }),
      { numRuns: 30 }
    );
  });

  test('keeps every choice in memory when a write fails, exactly as with working storage', () => {
    fc.assert(
      fc.property(arbitraryStored, arbitraryEvents, fc.subarray(STORAGE_KEYS), (stored, events, unwritable) => {
        localStorage.clear();
        putStored(stored);

        const working = createActor(preferencesMachine).start();
        for (const event of events) working.send(event);
        const expected = working.getSnapshot().context;
        working.stop();

        localStorage.clear();
        putStored(stored);
        const unwritableKeys = new Set(unwritable);
        const original = Storage.prototype.setItem;
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
          if (unwritableKeys.has(key)) throw new Error('quota exceeded');
          original.call(this, key, value);
        });
        try {
          const actor = createActor(preferencesMachine).start();
          for (const event of events) actor.send(event);
          expect(actor.getSnapshot().status).toBe('active');
          expect(actor.getSnapshot().context).toEqual(expected);
          actor.stop();
        } finally {
          setItem.mockRestore();
        }
      }),
      { numRuns: 30 }
    );
  });

  test('an event writes only the key it changes, and the mode and palette along with a theme', () => {
    fc.assert(
      fc.property(arbitraryStored, arbitraryEvents, (stored, events) => {
        localStorage.clear();
        putStored(stored);
        const setItem = vi.spyOn(Storage.prototype, 'setItem');
        try {
          const actor = createActor(preferencesMachine).start();
          expect(setItem, 'reading the preferences writes nothing back').not.toHaveBeenCalled();
          for (const event of events) {
            setItem.mockClear();
            actor.send(event);
            const context = actor.getSnapshot().context;
            const written = setItem.mock.calls.map(([key]) => key as string).sort();
            expect(written, `${event.type} writes only what it changes`).toEqual([...changedKeys(event)].sort());
            for (const [key, value] of setItem.mock.calls) expect(value, `${event.type} writes ${key}`).toBe(valueOf(context, key as string));
          }
          actor.stop();
        } finally {
          setItem.mockRestore();
        }
      }),
      { numRuns: 30 }
    );
  });

  test('the document shows exactly the chosen appearance after any sequence of preference and system changes', () => {
    fc.assert(
      fc.property(fc.boolean(), arbitraryAppearanceEvents, fc.array(fc.boolean(), { maxLength: 8 }), (initialDark, events, systemChanges) => {
        const media = installMatchMedia(initialDark);
        localStorage.clear();
        const root = document.documentElement;
        root.classList.add('theme-ocean', 'theme-solarized-dark', 'dark');
        try {
          const actor = createActor(preferencesMachine).start();
          const check = () => {
            const context = actor.getSnapshot().context;
            const dark = isDark(context.theme, context.mode, context.systemIsDark);
            expect(rootClasses()).toEqual(expectedClasses(context));
            expect(root.style.colorScheme).toBe(dark ? 'dark' : 'light');
            expect(root.dataset.accent).toBe(context.accent);
            expect(meta!.content).toBe(themeColor(context.theme, context.palette, dark));
          };

          check();
          for (const event of events) {
            actor.send(event);
            check();
          }
          for (const change of systemChanges) {
            media.fire(change);
            check();
            expect(actor.getSnapshot().context.systemIsDark).toBe(change);
          }
          actor.stop();
          expect(media.listeners.size).toBe(0);
        } finally {
          media.restore();
        }
      }),
      { numRuns: 30 }
    );
  });
});

describe('keep a mode carried over from the old themes once a theme is chosen (743e023)', () => {
  test('choosing a theme keeps the mode the reader had, and a reload finds it again', () => {
    fc.assert(
      fc.property(arbitraryStored, arbitraryAppearanceEvents, (stored, events) => {
        localStorage.clear();
        putStored(stored);

        const first = createActor(preferencesMachine).start();
        for (const event of events) first.send(event);
        const chosen = first.getSnapshot().context;
        first.stop();

        const second = createActor(preferencesMachine).start();
        const reloaded = second.getSnapshot().context;
        expect({
          theme: reloaded.theme,
          mode: reloaded.mode,
          palette: reloaded.palette,
          accent: reloaded.accent,
          readOnly: reloaded.readOnly,
        }).toEqual({
          theme: chosen.theme,
          mode: chosen.mode,
          palette: chosen.palette,
          accent: chosen.accent,
          readOnly: chosen.readOnly,
        });
        expect(rootClasses()).toEqual(expectedClasses(reloaded));
        second.stop();
      }),
      { numRuns: 40 }
    );
  });
});

describe('keep text readable on every fill, not only on a sheet (d4b7328)', () => {
  test('a stored palette decides the colours, and an old theme only speaks while nothing newer is stored', () => {
    fc.assert(
      fc.property(arbitraryStored, (stored) => {
        localStorage.clear();
        putStored(stored);
        const actor = createActor(preferencesMachine).start();
        const context = actor.getSnapshot().context;
        const theme = known(THEMES, stored.theme);
        const mode = known(MODES, stored.mode);
        const palette = known(PALETTES, stored.palette);
        const expectedPalette = palette ?? (theme || stored.palette !== null ? 'neutral' : paletteFromLegacy(stored.legacy));
        const expectedMode = mode ?? (theme ? 'system' : modeFromLegacy(stored.legacy));
        expect(context.palette, `palette from ${JSON.stringify(stored)}`).toBe(expectedPalette);
        expect(context.mode, `mode from ${JSON.stringify(stored)}`).toBe(expectedMode);
        expect(rootClasses()).toEqual(expectedClasses({ ...context, systemIsDark: actor.getSnapshot().context.systemIsDark }));
        actor.stop();
      }),
      { numRuns: 60 }
    );
  });
});
