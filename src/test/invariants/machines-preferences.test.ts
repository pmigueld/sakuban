import { describe, expect, it } from 'vitest';
import { fromCallback, getInitialSnapshot } from 'xstate';
import { preferencesMachine } from '../../features/theme/preferencesMachine';
import {
  breaches,
  edgeBreaches,
  eventTypesWithoutEdges,
  pathIs,
  serialize,
  walkMachine,
  type WalkSnapshot,
} from './machineWalk';

const THEMES = ['modern', 'retro'];
const MODES = ['system', 'light', 'dark'];
const PALETTES = ['neutral', 'catppuccin', 'solarized'];
const ACCENTS = ['blue', 'emerald', 'violet', 'amber'];
const APPEARANCE = ['theme', 'mode', 'palette', 'accent', 'systemIsDark'];

const events = [
  ...THEMES.map((theme) => ({ type: 'SET_THEME', theme })),
  ...MODES.map((mode) => ({ type: 'SET_MODE', mode })),
  ...PALETTES.map((palette) => ({ type: 'SET_PALETTE', palette })),
  { type: 'SYSTEM_DARK_CHANGED', isDark: true },
  { type: 'SYSTEM_DARK_CHANGED', isDark: false },
  ...ACCENTS.map((accent) => ({ type: 'SET_ACCENT', accent })),
  { type: 'SET_READ_ONLY', readOnly: true },
  { type: 'SET_READ_ONLY', readOnly: false },
  { type: 'TOGGLE_READ_ONLY' },
];

const machine = preferencesMachine.provide({ actors: { systemTheme: fromCallback(() => {}) } });

const walk = walkMachine({
  machine,
  events,
  recordActions: true,
  rest: () => true,
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

const named: Record<string, [field: string, payload: string | null]> = {
  SET_THEME: ['theme', 'theme'],
  SET_MODE: ['mode', 'mode'],
  SET_PALETTE: ['palette', 'palette'],
  SYSTEM_DARK_CHANGED: ['systemIsDark', 'isDark'],
  SET_ACCENT: ['accent', 'accent'],
  SET_READ_ONLY: ['readOnly', 'readOnly'],
  TOGGLE_READ_ONLY: ['readOnly', null],
};

const written: Record<string, string[]> = {
  SET_THEME: ['persistMode', 'persistPalette', 'persistTheme'],
  SET_MODE: ['persistMode'],
  SET_PALETTE: ['persistPalette'],
  SYSTEM_DARK_CHANGED: [],
  SET_ACCENT: ['persistAccent'],
  SET_READ_ONLY: ['persistReadOnly'],
  TOGGLE_READ_ONLY: ['persistReadOnly'],
};

describe('the preferences the interface can hold', () => {
  it('reaches every combination of the choices it offers', () => {
    expect(walk.snapshots.size).toBe(288);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'SET_THEME',
        'SET_MODE',
        'SET_PALETTE',
        'SET_ACCENT',
        'SYSTEM_DARK_CHANGED',
        'SET_READ_ONLY',
        'TOGGLE_READ_ONLY',
      ])
    ).toEqual([]);
  });

  it('every value it can hold is one the appearance code can draw', () => {
    const held = breaches(
      walk,
      (snapshot) => {
        const value = context(snapshot);
        return (
          THEMES.includes(value.theme) &&
          MODES.includes(value.mode) &&
          PALETTES.includes(value.palette) &&
          ACCENTS.includes(value.accent) &&
          typeof value.readOnly === 'boolean' &&
          typeof value.systemIsDark === 'boolean'
        );
      }
    );
    expect(held).toEqual([]);
  });

  it('an event changes only the field it names', () => {
    const stray = edgeBreaches(walk, (edge, from, to) => {
      const [field] = named[edge.event.type];
      const changed = Object.keys(context(from)).filter(
        (key) => serialize(context(from)[key]) !== serialize(context(to)[key])
      );
      return changed.every((key) => key === field);
    });
    expect(stray).toEqual([]);
  });

  it('the field an event names takes the value the event carries', () => {
    const wrong = edgeBreaches(walk, (edge, from, to) => {
      const [field, payload] = named[edge.event.type];
      if (payload === null) return context(to).readOnly === !context(from).readOnly;
      return serialize(context(to)[field]) === serialize((edge.event as Record<string, unknown>)[payload]);
    });
    expect(wrong).toEqual([]);
  });

  it('a read-only change never touches the appearance, and an appearance change never touches read-only', () => {
    const crossed = edgeBreaches(walk, (edge, from, to) => {
      const readOnlyEvent = edge.event.type === 'SET_READ_ONLY' || edge.event.type === 'TOGGLE_READ_ONLY';
      if (readOnlyEvent) {
        return APPEARANCE.every((key) => serialize(context(from)[key]) === serialize(context(to)[key]));
      }
      return context(from).readOnly === context(to).readOnly;
    });
    expect(crossed).toEqual([]);
  });

  it('every change writes exactly the stored keys it affects', () => {
    const missed = edgeBreaches(walk, (edge) => {
      const writes = edge.actions.filter((action) => action.startsWith('persist')).sort();
      return serialize(writes) === serialize(written[edge.event.type]);
    });
    expect(missed).toEqual([]);
  });

  it('a change of appearance redraws the page, and a read-only change never does', () => {
    const wrong = edgeBreaches(walk, (edge, from, to) => {
      const changed = APPEARANCE.some((key) => serialize(context(from)[key]) !== serialize(context(to)[key]));
      const applied = edge.actions.includes('applyAppearance');
      const readOnlyEvent = edge.event.type === 'SET_READ_ONLY' || edge.event.type === 'TOGGLE_READ_ONLY';
      return (!changed || applied) && (!applied || !readOnlyEvent);
    });
    expect(wrong).toEqual([]);
  });

  it('never leaves its single active state', () => {
    const elsewhere = breaches(walk, (snapshot) => pathIs(snapshot, 'active'));
    expect(elsewhere).toEqual([]);
  });
});

describe('the appearance the machine starts from', () => {
  const stored: Record<string, Array<string | null>> = {
    sakuban_theme: [null, 'modern', 'retro', 'elsewhere'],
    sakuban_mode: [null, 'system', 'light', 'dark', 'elsewhere'],
    sakuban_palette: [null, 'neutral', 'catppuccin', 'solarized', 'elsewhere'],
    sakuban_active_highlight_style: [null, 'blue', 'emerald', 'violet', 'amber', 'elsewhere'],
    sakuban_read_only: [null, 'true', 'false', 'elsewhere'],
    sakuban_canvas_theme: [null, 'dark', 'paper', 'solarized-dark', 'solarized-light', 'ocean', 'elsewhere'],
  };

  it('is one the code can draw for every combination of values storage can hold', () => {
    const [theme, mode, palette, accent, readOnly, legacy] = Object.keys(stored).map((key) => stored[key]);
    const unreadable: string[] = [];
    let combinations = 0;
    for (const themeValue of theme) {
      for (const modeValue of mode) {
        for (const paletteValue of palette) {
          for (const accentValue of accent) {
            for (const readOnlyValue of readOnly) {
              for (const legacyValue of legacy) {
                localStorage.clear();
                const entries: Array<[string, string | null]> = [
                  ['sakuban_theme', themeValue],
                  ['sakuban_mode', modeValue],
                  ['sakuban_palette', paletteValue],
                  ['sakuban_active_highlight_style', accentValue],
                  ['sakuban_read_only', readOnlyValue],
                  ['sakuban_canvas_theme', legacyValue],
                ];
                for (const [key, value] of entries) if (value !== null) localStorage.setItem(key, value);
                const initial = getInitialSnapshot(machine) as unknown as WalkSnapshot;
                const value = context(initial);
                combinations += 1;
                const drawable =
                  THEMES.includes(value.theme) &&
                  MODES.includes(value.mode) &&
                  PALETTES.includes(value.palette) &&
                  ACCENTS.includes(value.accent) &&
                  typeof value.readOnly === 'boolean';
                if (!drawable) unreadable.push(serialize({ entries, value }));
              }
            }
          }
        }
      }
    }
    localStorage.clear();
    expect(combinations).toBe(16800);
    expect(unreadable).toEqual([]);
  }, 30_000);
});
