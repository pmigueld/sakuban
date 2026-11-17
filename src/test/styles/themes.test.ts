import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ACCENT_OPTIONS, THEME_META_COLORS } from '../../features/theme/themeConstants';
import { fadedClasses, fadedSelectors, variantsWithoutPressedFace } from './guards';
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
    const faded = fadedSelectors(withoutComments(read(file))).filter((selector) => !DIMMED_ON_PURPOSE.includes(selector));
    expect(faded).toEqual([]);
  });

  test.each(files)('%s gives every filled variant its own face while pressed', (file) => {
    expect(variantsWithoutPressedFace(withoutComments(read(file)))).toEqual([]);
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

  test.each(['features', 'ui'].flatMap(walk))('%s fades no text with a class', (file) => {
    expect(fadedClasses(readFileSync(join(source, file), 'utf8'))).toEqual([]);
  });
});

/** A guard that lets something through is worse than none: each is shown what it has to catch. */
describe('the guards', () => {
  test.each([
    ['a plain rule', `.label { opacity: 0.5; }`, ['.label']],
    ['a percentage', `.label { opacity: 50%; }`, ['.label']],
    ['a control that can be used', `button:not(:disabled) { opacity: 0.5; }`, ['button:not(:disabled)']],
    ['one selector of a list', `.label, button:disabled { opacity: 0.5; }`, ['.label']],
    ['a hover', `.row:hover { color: red; opacity: .8 }`, ['.row:hover']],
    ['a control that is either disabled or only hovered', `button:is(:hover, :disabled) { opacity: 0.5; }`, ['button:is(:hover, :disabled)']],
  ])('a faded selector is caught: %s', (_, css, caught) => {
    expect(fadedSelectors(css)).toEqual(caught);
  });

  test.each([
    ['a disabled control', `button:disabled { opacity: 0.5; }`],
    ['a disabled or pending control', `[data-slot='x']:is([data-pending], [data-disabled]) { opacity: 0.5; }`],
    ['a row holding a disabled control', `[data-slot='switch-row']:has([data-disabled]) { opacity: 0.5; }`],
    ['hidden and shown', `.actions { opacity: 0; } .actions:hover { opacity: 1; }`],
    ['a step of an animation', `@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }`],
  ])('what is not a fade is let through: %s', (_, css) => {
    expect(fadedSelectors(css)).toEqual([]);
  });

  test('a fading class is caught, in every way of writing one', () => {
    const written = 'opacity-70 hover:opacity-80 opacity-[.5] text-ink-3/70 text-[var(--ink)]/50 text-(--ink)/50 text-bad/[0.5]';
    expect(fadedClasses(written)).toEqual(['opacity-70', 'opacity-80', 'opacity-[.5]', 'text-ink-3/70', 'text-[var(--ink)]/50', 'text-(--ink)/50', 'text-bad/[0.5]']);
  });

  test('a class that only looks like one is let through', () => {
    expect(fadedClasses('opacity-0 group-hover:opacity-100 text-sm/6 text-[11.5px]/5 text-[11px] text-ink-3 w-1/2')).toEqual([]);
  });

  const plain = `[data-slot='button']:active:not(:disabled) { background: grey; }`;
  const filled = `[data-slot='button'][data-variant='primary'] { background: blue; color: white; }`;

  test('a filled variant with no pressed face of its own is caught', () => {
    expect(variantsWithoutPressedFace(`${plain} ${filled}`)).toEqual(['button primary']);
    // Hovered is not pressed: from the keyboard there is no pointer over it.
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:hover { background: navy; }`)).toEqual(['button primary']);
    // Pressed and hovered at once is still not pressed from the keyboard.
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:hover:active { background: navy; }`)).toEqual(['button primary']);
    // Ruling the pressed state out is not saying what it looks like.
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:not(:active) { background: navy; }`)).toEqual(['button primary']);
  });

  test('a filled variant that says what it is when pressed is let through', () => {
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:active:not(:disabled) { background: navy; }`)).toEqual([]);
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:is(:hover, :active) { background: navy; }`)).toEqual([]);
    expect(variantsWithoutPressedFace(`${plain} ${filled} [data-slot='button'][data-variant='primary']:is(:hover, :active):not([data-pending], [data-disabled]) { background: navy; }`)).toEqual([]);
    // A variant that only changes its text keeps the plain face, pressed too, and that pairing is measured.
    expect(variantsWithoutPressedFace(`${plain} [data-slot='button'][data-variant='danger'] { color: red; }`)).toEqual([]);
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
