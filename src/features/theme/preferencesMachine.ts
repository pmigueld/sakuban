import { setup, assign, fromCallback } from 'xstate';
import {
  BUILT_IN_THEME_IDS,
  SYSTEM_THEME,
  THEME_ROLES,
  canonicalHexColor,
  isBuiltInThemeId,
  parsePublishedTheme,
  serializeThemeFile,
  textOnAccent,
  type BuiltInThemeId,
  type PublishedTheme,
  type ThemesSnapshot,
} from '../../core/theme';
import { CanvasTheme, EffectiveTheme, ActiveHighlightStyle } from './types';
import { THEME_META_COLORS, THEME_OPTIONS } from './themeConstants';

/**
 * A change to what the page looks like that the reader did not make in the menu, so that they can
 * be told: a theme chosen outside the page, the colours of the theme in use changed under its
 * name, or the theme in use no longer published.
 */
export interface TakenUpTheme {
  name: string;
  reason: 'chosen' | 'changed' | 'removed';
}

export interface PreferencesContext {
  canvasTheme: CanvasTheme;
  systemIsDark: boolean;
  activeHighlightStyle: ActiveHighlightStyle;
  readOnly: boolean;
  /** The published themes, as the server last listed them. Before that, the remembered one at most. */
  published: PublishedTheme[];
  /** The mark of the outside choice this page has already acted on. */
  appliedGeneration: string | null;
  takenUp: TakenUpTheme | null;
}

export type PreferencesEvent =
  | { type: 'SET_THEME'; theme: CanvasTheme }
  | { type: 'SYSTEM_DARK_CHANGED'; isDark: boolean }
  | { type: 'SET_HIGHLIGHT_STYLE'; style: ActiveHighlightStyle }
  | { type: 'SET_READ_ONLY'; readOnly: boolean }
  | { type: 'TOGGLE_READ_ONLY' }
  | { type: 'THEMES_LOADED'; snapshot: ThemesSnapshot };

const THEME_KEY = 'sakuban_canvas_theme';
const HIGHLIGHT_KEY = 'sakuban_active_highlight_style';
const READ_ONLY_KEY = 'sakuban_read_only';
/** The published theme being worn, so the next start can paint it before the server has answered. */
const THEME_CACHE_KEY = 'sakuban_theme_cache';
const GENERATION_KEY = 'sakuban_theme_generation';

const HIGHLIGHT_STYLES: ActiveHighlightStyle[] = ['blue', 'emerald', 'violet', 'amber'];

const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

/** Storage can be missing or refuse access (private browsing, disabled storage, quota). */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A write that fails leaves the preference in memory: it lasts for this page only. */
function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to do; the machine still holds the choice.
  }
}

function removeStored(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // As above.
  }
}

/** The remembered theme, checked again: storage is no more trusted than the file it came from. */
function readCachedTheme(): PublishedTheme | null {
  const text = readStored(THEME_CACHE_KEY);
  if (text === null) return null;
  try {
    return parsePublishedTheme(JSON.parse(text));
  } catch {
    return null;
  }
}

/** A browser or test without matchMedia counts as "not dark". */
function systemPrefersDark(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(SYSTEM_THEME_QUERY).matches;
  } catch {
    return false;
  }
}

function readInitialPreferences(): PreferencesContext {
  const storedTheme = readStored(THEME_KEY);
  const storedHighlight = readStored(HIGHLIGHT_KEY);

  let canvasTheme: CanvasTheme = SYSTEM_THEME;
  let published: PublishedTheme[] = [];
  if (storedTheme === SYSTEM_THEME || isBuiltInThemeId(storedTheme)) {
    canvasTheme = storedTheme;
  } else if (storedTheme !== null) {
    // A published theme is only as good as its remembered colours until the server lists it again.
    const cached = readCachedTheme();
    if (cached && cached.id === storedTheme) {
      canvasTheme = storedTheme;
      published = [cached];
    }
  }

  return {
    canvasTheme,
    systemIsDark: systemPrefersDark(),
    activeHighlightStyle: HIGHLIGHT_STYLES.find((style) => style === storedHighlight) ?? 'blue',
    readOnly: readStored(READ_ONLY_KEY) === 'true',
    published,
    appliedGeneration: readStored(GENERATION_KEY),
    takenUp: null,
  };
}

export function computeEffectiveTheme(
  canvasTheme: CanvasTheme,
  systemIsDark: boolean,
  published: readonly PublishedTheme[] = []
): EffectiveTheme {
  if (isBuiltInThemeId(canvasTheme)) return canvasTheme;
  // A choice that names nothing known falls back to following the system.
  return published.find((theme) => theme.id === canvasTheme) ?? (systemIsDark ? 'dark' : 'paper');
}

/** The name a reader knows a choice by. */
export function themeDisplayName(id: CanvasTheme, published: readonly PublishedTheme[]): string {
  return THEME_OPTIONS.find((option) => option.id === id)?.name ?? published.find((theme) => theme.id === id)?.name ?? id;
}

const THEME_CLASSES = ['dark', 'theme-custom', ...BUILT_IN_THEME_IDS.map((id) => `theme-${id}`)];

/**
 * Paints a theme. A built-in theme is a class and nothing else. A published theme is the built-in
 * theme of its appearance with its own colours set over it one property at a time, so whatever a
 * published theme does not set (status colours, shadows) stays that of a complete theme. Only
 * colours that are still plain hex when they get here are set.
 */
export function applyThemeToDOM(effectiveTheme: EffectiveTheme, accent: ActiveHighlightStyle = 'blue'): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  const published = typeof effectiveTheme === 'string' ? null : effectiveTheme;
  const base: BuiltInThemeId = published ? (published.appearance === 'dark' ? 'dark' : 'paper') : (effectiveTheme as BuiltInThemeId);
  const isDark = base === 'dark' || base === 'solarized-dark';

  root.classList.remove(...THEME_CLASSES);
  if (isDark) root.classList.add('dark');
  root.style.colorScheme = isDark ? 'dark' : 'light';
  root.classList.add(`theme-${base}`);
  if (published) root.classList.add('theme-custom');
  root.dataset.accent = accent;

  for (const role of THEME_ROLES) root.style.removeProperty(`--${role}`);
  root.style.removeProperty('--accent-on');
  if (published) {
    // The reader's own accent, when they picked one, comes from the stylesheet and wins.
    const ownAccent = accent === 'blue';
    for (const role of THEME_ROLES) {
      if (!ownAccent && (role === 'accent' || role === 'accent-ink')) continue;
      const color = canonicalHexColor(published.colors[role]);
      if (color) root.style.setProperty(`--${role}`, color);
    }
    const accentColor = canonicalHexColor(published.colors.accent);
    if (ownAccent && accentColor) root.style.setProperty('--accent-on', textOnAccent(accentColor));
  }

  const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (metaTheme) {
    metaTheme.content = (published && canonicalHexColor(published.colors.chrome)) || THEME_META_COLORS[base] || '#09090b';
  }
}

/**
 * What a fresh list from the server changes. The list is the truth about what is published: a
 * theme the reader was wearing that is no longer in it is dropped. A choice made outside the page
 * is taken up once, the first time its mark is seen and its theme can be found; after that the
 * reader's own choice stands until something outside chooses again.
 *
 * Whenever this changes what the reader sees, `takenUp` says how, including when the colours of
 * the theme in use were replaced under the same name without anything being chosen.
 */
export function takeUpThemes(
  current: Pick<PreferencesContext, 'canvasTheme' | 'appliedGeneration' | 'published'>,
  snapshot: ThemesSnapshot
): Pick<PreferencesContext, 'canvasTheme' | 'published' | 'appliedGeneration' | 'takenUp'> {
  const published = snapshot.themes;
  const known = (id: string) => id === SYSTEM_THEME || isBuiltInThemeId(id) || published.some((theme) => theme.id === id);
  const worn = current.published.find((theme) => theme.id === current.canvasTheme) ?? null;

  let canvasTheme = current.canvasTheme;
  let appliedGeneration = current.appliedGeneration;
  let takenUp: TakenUpTheme | null = null;

  if (!known(canvasTheme)) {
    takenUp = { name: worn?.name ?? canvasTheme, reason: 'removed' };
    canvasTheme = SYSTEM_THEME;
  }

  const { selection } = snapshot;
  if (selection && selection.generation !== appliedGeneration && known(selection.theme)) {
    if (selection.theme !== canvasTheme) takenUp = { name: themeDisplayName(selection.theme, published), reason: 'chosen' };
    canvasTheme = selection.theme;
    appliedGeneration = selection.generation;
  }

  const now = published.find((theme) => theme.id === canvasTheme) ?? null;
  if (takenUp === null && worn && now && worn.id === now.id && serializeThemeFile(worn) !== serializeThemeFile(now)) {
    takenUp = { name: now.name, reason: 'changed' };
  }
  return { canvasTheme, published, appliedGeneration, takenUp };
}

/**
 * The OS dark-mode listener lives in the machine, so the machine alone knows
 * when the system theme changes; nothing outside it has to wire this up.
 */
const systemTheme = fromCallback(({ sendBack }) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

  let media: MediaQueryList;
  try {
    media = window.matchMedia(SYSTEM_THEME_QUERY);
  } catch {
    return;
  }
  if (typeof media.addEventListener !== 'function') return;

  const onChange = (event: MediaQueryListEvent) => {
    const changed: PreferencesEvent = { type: 'SYSTEM_DARK_CHANGED', isDark: event.matches };
    sendBack(changed);
  };
  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
});

export const preferencesMachine = setup({
  types: {
    context: {} as PreferencesContext,
    events: {} as PreferencesEvent,
  },
  actors: {
    systemTheme,
  },
  actions: {
    applyTheme: ({ context }) => {
      applyThemeToDOM(computeEffectiveTheme(context.canvasTheme, context.systemIsDark, context.published), context.activeHighlightStyle);
    },
    persistTheme: ({ context }) => {
      writeStored(THEME_KEY, context.canvasTheme);
      // The colours of a published theme are remembered with the choice, and forgotten with it.
      const worn = context.published.find((theme) => theme.id === context.canvasTheme);
      if (worn) writeStored(THEME_CACHE_KEY, JSON.stringify(worn));
      else removeStored(THEME_CACHE_KEY);
    },
    persistGeneration: ({ context }) => {
      if (context.appliedGeneration !== null) writeStored(GENERATION_KEY, context.appliedGeneration);
    },
    persistHighlightStyle: ({ context }) => {
      writeStored(HIGHLIGHT_KEY, context.activeHighlightStyle);
    },
    persistReadOnly: ({ context }) => {
      writeStored(READ_ONLY_KEY, String(context.readOnly));
    },
  },
  guards: {
    changesWhatIsStored: ({ context, event }) => {
      if (event.type !== 'THEMES_LOADED') return false;
      const next = takeUpThemes(context, event.snapshot);
      const worn = (themes: readonly PublishedTheme[], id: string) => JSON.stringify(themes.find((theme) => theme.id === id) ?? null);
      return (
        next.canvasTheme !== context.canvasTheme ||
        next.appliedGeneration !== context.appliedGeneration ||
        worn(next.published, next.canvasTheme) !== worn(context.published, context.canvasTheme)
      );
    },
  },
}).createMachine({
  id: 'preferences',
  initial: 'active',
  context: () => readInitialPreferences(),
  // Paint the stored preferences once; what was just read needs no writing back.
  entry: ['applyTheme'],
  states: {
    active: {
      invoke: { src: 'systemTheme' },
      on: {
        SET_THEME: {
          actions: [
            assign({
              canvasTheme: ({ event }) => event.theme,
            }),
            'applyTheme',
            'persistTheme',
          ],
        },
        SYSTEM_DARK_CHANGED: {
          actions: [
            assign({
              systemIsDark: ({ event }) => event.isDark,
            }),
            'applyTheme',
          ],
        },
        SET_HIGHLIGHT_STYLE: {
          actions: [
            assign({
              activeHighlightStyle: ({ event }) => event.style,
            }),
            // The accent decides whether a published theme's own accent is painted.
            'applyTheme',
            'persistHighlightStyle',
          ],
        },
        SET_READ_ONLY: {
          actions: [
            assign({
              readOnly: ({ event }) => event.readOnly,
            }),
            'persistReadOnly',
          ],
        },
        TOGGLE_READ_ONLY: {
          actions: [
            assign({
              readOnly: ({ context }) => !context.readOnly,
            }),
            'persistReadOnly',
          ],
        },
        THEMES_LOADED: [
          {
            // The choice, the outside mark or the colours being worn changed: store what did.
            guard: 'changesWhatIsStored',
            actions: [assign(({ context, event }) => takeUpThemes(context, event.snapshot)), 'applyTheme', 'persistTheme', 'persistGeneration'],
          },
          {
            // Only the list changed. There is nothing to store, and nothing new was taken up.
            actions: [assign(({ context, event }) => ({ ...takeUpThemes(context, event.snapshot), takenUp: context.takenUp }))],
          },
        ],
      },
    },
  },
});
