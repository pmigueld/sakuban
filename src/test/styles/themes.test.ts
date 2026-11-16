import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ACCENT_OPTIONS, THEME_META_COLORS } from '../../features/theme/themeConstants';
import { ACCENT_IDS, LOOKS, PAIRINGS, PAIRS, declared, measure, modern, read, retro, withoutComments } from './looks';

const styles = join(import.meta.dirname, '../../styles');
const contract = declared(modern, ':root');

/** The accent is the reader's choice: Modern's colours say what each one is, and retro reads them. */
const ACCENT = new Set(['--accent', '--accent-ink', ...ACCENT_IDS.flatMap((id) => [`--accent-${id}`, `--accent-${id}-ink`])]);
/** A theme may draw textures and name them for its own surfaces. */
const isTexture = (name: string) => name.startsWith('--grain-') || name.startsWith('--weave-');

describe('themes', () => {
  test('retro gives a value to every name modern does', () => {
    const own = declared(retro, ':root.theme-retro');
    const missing = [...contract].filter((name) => !own.has(name) && !ACCENT.has(name));
    expect(missing).toEqual([]);
  });

  test('retro adds no name of its own, beyond its textures', () => {
    const own = declared(retro, ':root.theme-retro');
    const extra = [...own].filter((name) => !contract.has(name) && !isTexture(name));
    expect(extra).toEqual([]);
  });

  test('dark modern only changes names the theme already has', () => {
    const extra = [...declared(modern, ':root.dark')].filter((name) => !contract.has(name));
    expect(extra).toEqual([]);
  });

  test('the styles name the accents the menu offers, and no others', () => {
    expect(ACCENT_IDS).toEqual(ACCENT_OPTIONS.map((option) => option.id));
  });
});

describe.each(PAIRS)('the $id colours', ({ css, light, dark }) => {
  test('only change names the theme already has', () => {
    const extra = [...declared(css, light), ...declared(css, dark)].filter((name) => !contract.has(name));
    expect(extra).toEqual([]);
  });

  // The light side is still in force in dark mode, so anything the dark side left out would show through.
  test('give every name a dark value that has a light one', () => {
    const own = declared(css, dark);
    expect([...declared(css, light)].filter((name) => !own.has(name))).toEqual([]);
  });

  test("change colours only: the faces, the shapes and the surfaces stay Modern's", () => {
    const kept = [...declared(css, light), ...declared(css, dark)].filter((name) => /^--(font|radius|surface)-/.test(name));
    expect(kept).toEqual([]);
  });
});

/**
 * Text is readable wherever it is set, 4.5:1 against what is under it, and the edge of a control
 * shows at 3:1. looks.ts lists every place the stylesheets put one colour on another, at rest and
 * in every state that changes the fill. Retro is held to the part of the list that can be measured:
 * its flat colours.
 */
describe.each(LOOKS)('$look', (look) => {
  const short = (value: string) => value.replace(/var\((--[\w-]+)\)/g, '$1').replace(/color-mix\(in oklab, /g, 'mix(');
  const cases = PAIRINGS.filter((pairing) => look.modern || !pairing.modernOnly).map((pairing) => ({
    pairing,
    title: `${pairing.where}: ${short(pairing.ink)} on ${pairing.on.map(short).join(' under ')}`,
  }));

  test.each(cases)('$title', ({ pairing }) => {
    const ratio = measure(pairing, look);
    expect(ratio, 'every colour in it is a plain colour').not.toBeNull();
    expect(ratio!).toBeGreaterThanOrEqual(pairing.min);
  });
});

/** Kit and feature styles read a theme; they never state a colour or a face themselves. */
describe('component styles', () => {
  const files = ['kit', 'features']
    .filter((dir) => existsSync(join(styles, dir)))
    .flatMap((dir) =>
      readdirSync(join(styles, dir))
        .filter((name) => name.endsWith('.css'))
        .map((name) => `${dir}/${name}`)
    );
  // Set in base.css or roles.css rather than by a theme.
  const FROM_BASE = ['--accent-wash', '--face-sans', '--face-serif', '--face-mono', '--font-sans', '--font-serif', '--font-mono'];
  // Set by UI SDK on the part itself. Each is listed on its component's page, under Styling.
  const FROM_UI_SDK = [
    '--anchor-width',
    '--anchor-height',
    '--available-width',
    '--available-height',
    '--transform-origin',
    '--arrow-offset',
    '--dialog-stack',
    '--segmented-control-indicator-top',
    '--segmented-control-indicator-left',
    '--segmented-control-indicator-width',
    '--segmented-control-indicator-height',
    '--meter-value',
    '--toast-swipe-x',
    '--toast-swipe-y',
  ];
  const known = new Set([...contract, ...FROM_BASE, ...FROM_UI_SDK]);

  test.each(files)('%s states no colour of its own', (file) => {
    const css = withoutComments(read(file));
    const literals = css.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(/g) ?? [];
    expect(literals).toEqual([]);
  });

  // Context highlighting dims what would not be sent to a model. That is its whole purpose, the
  // reader turns it on, and the dimmed text is meant to be passed over (spec/04-interface.md).
  const DIMMED_ON_PURPOSE = ['.sec.is-dim', '.sec.is-dim:hover'];

  // A colour role says how strong text is, and every role is measured. Opacity would weaken it unseen.
  test.each(files)('%s fades nothing but a control that cannot be used', (file) => {
    const css = withoutComments(read(file));
    const faded = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => {
        const value = /(?:^|;)\s*opacity:\s*([\d.]+)/.exec(body)?.[1];
        return value !== undefined && Number(value) > 0 && Number(value) < 1;
      })
      .map(([, selector]) => selector.trim().replace(/\s+/g, ' '))
      .filter((selector) => !/disabled|pending/.test(selector))
      // A step of an animation is not a resting state.
      .filter((selector) => !/^(from|to|[\d.]+%)(\s*,\s*(from|to|[\d.]+%))*$/.test(selector))
      .filter((selector) => !DIMMED_ON_PURPOSE.includes(selector));
    expect(faded).toEqual([]);
  });

  test.each(files)('%s reads only names a theme declares', (file) => {
    const css = withoutComments(read(file));
    const local = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
    const unknown = [...css.matchAll(/var\(\s*(--[\w-]+)/g)]
      .map((match) => match[1])
      .filter((name) => !known.has(name) && !local.has(name));
    expect([...new Set(unknown)]).toEqual([]);
  });
});

/** The same rule for the classes a component puts on its own markup. */
describe('component markup', () => {
  const source = join(import.meta.dirname, '../..');
  const walk = (dir: string): string[] =>
    readdirSync(join(source, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(`${dir}/${entry.name}`) : entry.name.endsWith('.tsx') ? [`${dir}/${entry.name}`] : []
    );

  test.each(['features', 'ui'].flatMap(walk))('%s fades no text with an opacity class', (file) => {
    const tsx = readFileSync(join(source, file), 'utf8');
    const faded = (tsx.match(/\bopacity-\d+\b|\btext-[\w-]+\/\d+\b/g) ?? []).filter((name) => !/^opacity-(0|100)$/.test(name));
    expect(faded).toEqual([]);
  });
});

/** The browser is told the header's colour, so the two have to be the same colour. */
describe("the browser's theme colour", () => {
  const header = (look: string) => LOOKS.find((entry) => entry.look === look)!.value('--chrome');

  test.each(['neutral', 'catppuccin', 'solarized'] as const)('%s matches its header, light and dark', (id) => {
    expect(THEME_META_COLORS[id].light).toBe(header(`${id} light`));
    expect(THEME_META_COLORS[id].dark).toBe(header(`${id} dark`));
  });

  test('retro matches its header', () => {
    expect(THEME_META_COLORS.retro).toBe(header('retro'));
  });
});
