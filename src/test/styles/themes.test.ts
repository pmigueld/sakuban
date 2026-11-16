import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ACCENT_OPTIONS, THEME_META_COLORS } from '../../features/theme/themeConstants';

const styles = join(import.meta.dirname, '../../styles');
const read = (path: string) => readFileSync(join(styles, path), 'utf8');
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The custom properties a rule block declares. */
function declared(css: string, selector: string): Set<string> {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`No ${selector} block`);
  const block = css.slice(at, css.indexOf('\n}', at));
  return new Set([...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]));
}

const modern = withoutComments(read('themes/modern.css'));
const retro = withoutComments(read('themes/retro.css'));
const contract = declared(modern, ':root');

/** Modern's other colour pairs: each is a class on the root, with `dark` beside it for its dark side. */
const PAIRS = ['catppuccin', 'solarized'].map((id) => ({
  id,
  css: withoutComments(read(`themes/modern-${id}.css`)),
  light: `:root.palette-${id}`,
  dark: `:root.palette-${id}.dark`,
}));

const ACCENTS = ACCENT_OPTIONS.map((option) => option.id);
/** The accent is the reader's choice: Modern's colours say what each one is, and retro reads them. */
const ACCENT = new Set(['--accent', '--accent-ink', ...ACCENTS.flatMap((id) => [`--accent-${id}`, `--accent-${id}-ink`])]);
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

  test('change colours only: the faces, the shapes and the surfaces stay Modern\'s', () => {
    const kept = [...declared(css, light), ...declared(css, dark)].filter((name) => /^--(font|radius|surface)-/.test(name));
    expect(kept).toEqual([]);
  });
});

/** Relative luminance and contrast of two hex colours, after WCAG 2. */
function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** `color-mix(in oklab, a share, b)` of two hex colours, as the browser mixes them. */
function mix(a: string, share: number, b: string): string {
  const linear = (hex: string) =>
    [1, 3, 5].map((at) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  const oklab = (hex: string) => {
    const [r, g, b] = linear(hex);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [x, y] = [oklab(a), oklab(b)];
  const [L, A, B] = x.map((value, i) => value * share + y[i] * (1 - share));
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const channels = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const byte = (value: number) => {
    const gamma = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, gamma)) * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channels.map(byte).join('')}`;
}
/** The value a block gives a name, as written, when it is a plain colour. */
function valueIn(css: string, selector: string, name: string): string | undefined {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) return undefined;
  const block = css.slice(at, css.indexOf('}', at));
  return new RegExp(`(?:^|[\\s;{])${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(block)?.[1];
}

/**
 * Every set of colours the reader can be looking at. A name is read the way the browser resolves
 * it: from the most specific block that sets it, falling back to the ones beneath.
 */
interface Look {
  look: string;
  value: (name: string) => string | undefined;
  /** Retro lifts the selected card with a shadow; every Modern look draws an accent line round it. */
  outlinesSelection?: boolean;
}
const from =
  (...blocks: Array<[css: string, selector: string]>) =>
  (name: string) => {
    for (const [css, selector] of blocks) {
      const value = valueIn(css, selector, name);
      if (value) return value;
    }
    return undefined;
  };
const LOOKS: Look[] = [
  { look: 'neutral light', value: from([modern, ':root']), outlinesSelection: true },
  { look: 'neutral dark', value: from([modern, ':root.dark'], [modern, ':root']), outlinesSelection: true },
  ...PAIRS.flatMap(({ id, css, light, dark }) => [
    { look: `${id} light`, value: from([css, light], [modern, ':root']), outlinesSelection: true },
    { look: `${id} dark`, value: from([css, dark], [css, light], [modern, ':root.dark'], [modern, ':root']), outlinesSelection: true },
  ]),
  // Retro reads the light accents and sets its own label colour.
  { look: 'retro', value: from([retro, ':root.theme-retro'], [modern, ':root']) },
];

/** Every pairing of the given names, in every look. */
function pairings(inks: string[], surfaces: string[]) {
  return LOOKS.flatMap(({ look, value }) => inks.flatMap((ink) => surfaces.map((surface) => ({ look, value, ink, surface }))));
}
const SHEETS = ['--page', '--panel', '--raised'];

/** Text is readable wherever it is set: 4.5:1 against the surface under it. */
describe('text', () => {
  const cases = [
    ...pairings(['--ink', '--ink-2', '--ink-3'], SHEETS),
    ...pairings(['--ok', '--warn', '--bad', '--info'], SHEETS),
    ...pairings(['--chrome-ink', '--chrome-ink-2', '--chrome-ink-3'], ['--chrome']),
    ...pairings(['--desk-ink'], ['--desk']),
  ];

  test.each(cases)('$look: $ink reads on $surface', ({ value, ink, surface }) => {
    expect(value(ink), `${ink} is a plain colour`).toBeDefined();
    expect(value(surface), `${surface} is a plain colour`).toBeDefined();
    expect(contrast(value(ink)!, value(surface)!)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the accent', () => {
  const each = (looks: Look[]) => looks.flatMap(({ look, value }) => ACCENTS.map((id) => ({ look, value, id })));
  const cases = each(LOOKS);

  test.each(cases)('$look: $id carries its label at 4.5:1', ({ value, id }) => {
    expect(value(`--accent-${id}`), `--accent-${id} is a plain colour`).toBeDefined();
    expect(contrast(value(`--accent-${id}`)!, value('--on-accent')!)).toBeGreaterThanOrEqual(4.5);
  });

  // A link is accent text on a sheet. A pressed chip is accent text on `--accent-wash`, which
  // base.css mixes from the accent and the page.
  test.each(cases)('$look: $id reads as text on every sheet and on its own wash', ({ value, id }) => {
    const ink = value(`--accent-${id}-ink`);
    expect(ink, `--accent-${id}-ink is a plain colour`).toBeDefined();
    for (const surface of SHEETS) {
      expect(contrast(ink!, value(surface)!), surface).toBeGreaterThanOrEqual(4.5);
    }
    const wash = mix(value(`--accent-${id}`)!, 0.11, value('--page')!);
    expect(contrast(ink!, wash), 'its wash').toBeGreaterThanOrEqual(4.5);
  });

  test.each(each(LOOKS.filter((look) => look.outlinesSelection)))('$look: $id shows as the line round a selected card', ({ value, id }) => {
    for (const surface of ['--page', '--raised', '--desk']) {
      expect(contrast(value(`--accent-${id}`)!, value(surface)!), surface).toBeGreaterThanOrEqual(3);
    }
  });
});

/** A field or a button is made out by its edge, so the edge has to show: 3:1 against what it sits on. */
describe('the edge of a control', () => {
  const cases = pairings(['--well-border', '--control-border'], [...SHEETS, '--chrome']);

  test.each(cases)('$look: $ink shows on $surface', ({ value, ink, surface }) => {
    expect(value(ink), `${ink} is a plain colour`).toBeDefined();
    expect(contrast(value(ink)!, value(surface)!)).toBeGreaterThanOrEqual(3);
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

  test.each(files)('%s reads only names a theme declares', (file) => {
    const css = withoutComments(read(file));
    const local = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
    const unknown = [...css.matchAll(/var\(\s*(--[\w-]+)/g)]
      .map((match) => match[1])
      .filter((name) => !known.has(name) && !local.has(name));
    expect([...new Set(unknown)]).toEqual([]);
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
