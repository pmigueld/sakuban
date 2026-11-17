import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every set of colours the reader can be looking at, and every place in it where text or an edge
 * sits on a colour. themes.test.ts measures them all; nothing here knows about the test runner, so
 * the same list can be used to work out a new set of colours before it is written down.
 */

const styles = join(import.meta.dirname, '../../styles');
export const read = (path: string) => readFileSync(join(styles, path), 'utf8');
export const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The block a selector opens, without its braces. */
function blockOf(css: string, selector: string): string | undefined {
  const at = css.indexOf(`${selector} {`);
  return at === -1 ? undefined : css.slice(at + selector.length + 2, css.indexOf('\n}', at));
}

/** The custom properties a rule block declares. */
export function declared(css: string, selector: string): Set<string> {
  const block = blockOf(css, selector);
  if (block === undefined) throw new Error(`No ${selector} block`);
  return new Set([...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]));
}

/** The value a block gives a name, as written. */
export function valueIn(css: string, selector: string, name: string): string | undefined {
  return new RegExp(`(?:^|[\\s;{])${name}:\\s*([^;]+);`).exec(blockOf(css, selector) ?? '')?.[1].trim();
}

// ── The looks ─────────────────────────────────────────────────────────────────────────────────

export const modern = withoutComments(read('themes/modern.css'));
export const retro = withoutComments(read('themes/retro.css'));

/** Modern's other colour pairs: each is a class on the root, with `dark` beside it for its dark side. */
export const PAIRS = ['catppuccin', 'solarized'].map((id) => ({
  id,
  css: withoutComments(read(`themes/modern-${id}.css`)),
  light: `:root.palette-${id}`,
  dark: `:root.palette-${id}.dark`,
}));

export interface Look {
  look: string;
  /** A name's value as written, read the way the browser resolves it: from the most specific block that sets it. */
  value: (name: string) => string | undefined;
  /**
   * Modern's looks are plain colours and mixtures of them, so every fill can be worked out. Retro's
   * controls are gradients and its surfaces textures: only its flat colours can be measured here.
   */
  modern: boolean;
}

export const from =
  (...blocks: Array<[css: string, selector: string]>) =>
  (name: string) => {
    for (const [css, selector] of blocks) {
      const value = valueIn(css, selector, name);
      if (value !== undefined) return value;
    }
    return undefined;
  };

export const LOOKS: Look[] = [
  { look: 'neutral light', modern: true, value: from([modern, ':root']) },
  { look: 'neutral dark', modern: true, value: from([modern, ':root.dark'], [modern, ':root']) },
  ...PAIRS.flatMap(({ id, css, light, dark }) => [
    { look: `${id} light`, modern: true, value: from([css, light], [modern, ':root']) },
    { look: `${id} dark`, modern: true, value: from([css, dark], [css, light], [modern, ':root.dark'], [modern, ':root']) },
  ]),
  // Retro reads the light accents and sets its own label colour.
  { look: 'retro', modern: false, value: from([retro, ':root.theme-retro'], [modern, ':root']) },
];

// ── Colour ────────────────────────────────────────────────────────────────────────────────────

/** Red, green, blue and alpha, each 0 to 1, as sRGB. */
export type Colour = [number, number, number, number];

const toLinear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toGamma = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const clamp = (value: number) => Math.min(1, Math.max(0, value));

function toOklab([r, g, b]: number[]): number[] {
  const [lr, lg, lb] = [r, g, b].map(toLinear);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: number[]): number[] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((value) => clamp(toGamma(value)));
}

/** `color-mix(in oklab, a share, b)`: the two are mixed with their alpha multiplied in, as the browser does. */
export function mix(a: Colour, share: number, b: Colour): Colour {
  const alpha = a[3] * share + b[3] * (1 - share);
  if (alpha === 0) return [0, 0, 0, 0];
  const [x, y] = [toOklab(a), toOklab(b)];
  const lab = x.map((value, i) => (value * a[3] * share + y[i] * b[3] * (1 - share)) / alpha);
  const [r, g, bl] = fromOklab(lab);
  return [r, g, bl, alpha];
}

/** One colour laid over another. */
export function over(top: Colour, bottom: Colour): Colour {
  const alpha = top[3] + bottom[3] * (1 - top[3]);
  if (alpha === 0) return [0, 0, 0, 0];
  const channel = (i: number) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

/** Splits at the commas that are not inside brackets. */
function parts(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    else if (text[i] === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((part) => part.trim());
}

/**
 * The colour a value comes to in a look: a hex colour, `rgb()`, `transparent`, a `var()` of
 * another name, or a `color-mix(in oklab, …)` of those. Anything else (a gradient, a texture, a
 * shadow) has no single colour and gives `null`.
 */
export function colourOf(expression: string | undefined, look: Look, depth = 0): Colour | null {
  if (expression === undefined || depth > 16) return null;
  const text = expression.trim();
  let match: RegExpExecArray | null;

  if ((match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text))) {
    const byte = (at: number) => parseInt(match![1].slice(at, at + 2), 16) / 255;
    return [byte(0), byte(2), byte(4), match[2] ? parseInt(match[2], 16) / 255 : 1];
  }
  if (text === 'transparent') return [0, 0, 0, 0];
  if ((match = /^var\(\s*(--[\w-]+)\s*\)$/.exec(text))) return colourOf(look.value(match[1]), look, depth + 1);
  if ((match = /^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)(%?))?\s*\)$/.exec(text))) {
    const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
    return [Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255, alpha];
  }
  if ((match = /^color-mix\(([\s\S]*)\)$/.exec(text))) {
    const [space, first, second] = parts(match[1]);
    if (space !== 'in oklab' || first === undefined || second === undefined) return null;
    const side = (part: string) => {
      const found = /^([\s\S]*?)\s+([\d.]+)%$/.exec(part);
      return found ? { colour: found[1], share: Number(found[2]) / 100 } : { colour: part, share: undefined };
    };
    const [a, b] = [side(first), side(second)];
    const share = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share);
    const [x, y] = [colourOf(a.colour, look, depth + 1), colourOf(b.colour, look, depth + 1)];
    return x && y ? mix(x, share, y) : null;
  }
  return null;
}

/** Relative luminance and contrast, after WCAG 2. */
function luminance([r, g, b]: Colour): number {
  const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
export function contrast(a: Colour, b: Colour): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// ── What sits on what ─────────────────────────────────────────────────────────────────────────

export interface Pairing {
  /** Where this happens in the interface. */
  where: string;
  /** The text, or the edge, as a value. */
  ink: string;
  /** What it sits on, from the bottom layer up. */
  on: string[];
  /** 4.5 for text; 3 for an edge or a line that only has to show. */
  min: number;
  /** Needs fills that only Modern's looks can be measured for. */
  modernOnly?: boolean;
}

/** The contrast of a pairing in a look, or `null` when one of its colours is not a plain colour there. */
export function measure(pairing: Pairing, look: Look): number | null {
  let ground: Colour | null = null;
  for (const layer of pairing.on) {
    const colour = colourOf(layer, look);
    if (!colour) return null;
    ground = ground ? over(colour, ground) : colour;
  }
  const ink = colourOf(pairing.ink, look);
  if (!ink || !ground || ground[3] < 1) return null;
  return contrast(over(ink, ground), ground);
}

const v = (name: string) => `var(${name})`;
const tint = (name: string, percent: number) => `color-mix(in oklab, ${v(name)} ${percent}%, transparent)`;
const SHEETS = ['--page', '--panel', '--raised'];
const TEXT = ['--ink', '--ink-2', '--ink-3'];
const STATUS = ['--ok', '--warn', '--bad', '--info'];
const HEADER_TEXT = ['--chrome-ink', '--chrome-ink-2', '--chrome-ink-3'];
export const ACCENT_IDS = ['blue', 'emerald', 'violet', 'amber'];

const text = (where: string, inks: string[], grounds: string[][], modernOnly = false): Pairing[] =>
  inks.flatMap((ink) => grounds.map((on) => ({ where, ink: v(ink), on, min: 4.5, modernOnly })));
const each = (names: string[], ...above: string[]) => names.map((name) => [v(name), ...above]);

/**
 * Every pairing the stylesheets can produce. The first group is what a look is at rest, and every
 * look is held to it. The rest are fills made by mixing (a row under the pointer, a pressed button,
 * a card out of the light, a line of a diff): each is listed with the rule that makes it.
 */
export const PAIRINGS: Pairing[] = [
  // At rest.
  ...text('text on a sheet', [...TEXT, ...STATUS], each(SHEETS)),
  // The header also shows a warning: the dropped connection and the count of unsaved chapters.
  ...text('text in the header', [...HEADER_TEXT, '--warn'], [[v('--chrome')]]),
  ...text('text on the desk', ['--desk-ink'], [[v('--desk')]]),
  ...ACCENT_IDS.flatMap((id) => [
    ...text(`the label on a ${id} button`, ['--on-accent'], [[v(`--accent-${id}`)]]),
    ...text(`${id} text on a sheet (a link)`, [`--accent-${id}-ink`], each(SHEETS)),
    // base.css: --accent-wash, under the text of a pressed chip.
    ...text(`${id} text on its wash (a pressed chip)`, [`--accent-${id}-ink`], [[`color-mix(in oklab, ${v(`--accent-${id}`)} 11%, ${v('--page')})`]]),
  ]),
  ...['--well-border', '--control-border'].flatMap((edge) =>
    [...SHEETS, '--chrome'].map((surface) => ({ where: 'the edge of a control', ink: v(edge), on: [v(surface)], min: 3 }))
  ),

  // Under the pointer: --quiet-hover over a sheet (a menu item with its hint, a row of the margin or
  // the ledger with its figures), and the header's own over the header.
  ...text('text in a row under the pointer', [...TEXT, '--ok', '--warn', '--bad'], each(SHEETS, v('--quiet-hover')), true),
  ...text('header text under the pointer', [...HEADER_TEXT, '--warn'], [[v('--chrome'), v('--chrome-hover')]], true),
  // Pressed or chosen: --quiet-active. The rules that use it hand tertiary text the secondary colour.
  // A chosen row also shows figures in the status colours: the lines added and removed beside a changed file.
  ...text('text in a chosen row', ['--ink', '--ink-2', '--ok', '--warn', '--bad'], each(SHEETS, v('--quiet-active')), true),
  // In the header that is also a pressed chip, which can hold the count of unsaved chapters.
  ...text('header text in a chosen row or a pressed chip', ['--chrome-ink', '--chrome-ink-2', '--warn'], [[v('--chrome'), v('--chrome-active')]], true),

  // Buttons: the default face hovered and pressed, with its ordinary and its danger label.
  ...text('the label of a hovered or pressed button', ['--ink', '--bad'], [[v('--control-bg-hover')], [v('--control-bg-active')]], true),
  ...text('the label on a danger button, at rest, hovered or pressed', ['--on-accent'], [[v('--bad')], [`color-mix(in oklab, ${v('--bad')} 88%, ${v('--ink')})`]], true),
  ...ACCENT_IDS.flatMap((id) =>
    text(`the label on a hovered or pressed ${id} button`, ['--on-accent'], [[`color-mix(in oklab, ${v(`--accent-${id}`)} 88%, ${v('--ink')})`]], true)
  ),

  // The segmented control: its track over a sheet or the header, and the chosen segment.
  ...text('a segment that is not chosen', ['--ink-2'], each(SHEETS, v('--surface-track')), true),
  ...text('a segment in the header that is not chosen', ['--chrome-ink-2'], [[v('--chrome'), v('--surface-track')]], true),
  ...text('the chosen segment', ['--ink', '--chrome-ink'], [[v('--thumb-bg')]], true),

  // Cards in Columns: half lit and out of the light, with the links, table headings and broken
  // links a section can hold, its inline code (a tint of the text), and its run count under the pointer.
  ...text('text on a half-lit card', [...TEXT, '--bad', ...ACCENT_IDS.map((id) => `--accent-${id}-ink`)], [[v('--surface-card-near')]], true),
  ...text('text on a card out of the light', ['--ink-2', '--ink-3', '--bad', ...ACCENT_IDS.map((id) => `--accent-${id}-ink`)], [[v('--surface-card-far')]], true),
  ...text('inline code on a card', ['--ink'], [[v('--raised'), tint('--ink', 9)], [v('--surface-card-near'), tint('--ink', 9)]], true),
  ...text('inline code on a card out of the light', ['--ink-2'], [[v('--surface-card-far'), tint('--ink-2', 9)]], true),
  ...text('a half-lit card under the pointer', ['--ink'], [[v('--surface-card-near'), v('--quiet-hover')]], true),
  ...text('a card out of the light under the pointer', ['--ink-2'], [[v('--surface-card-far'), v('--quiet-hover')]], true),

  // Code, logs and diffs.
  ...text('text on code', [...TEXT, '--bad'], [[v('--code-bg')]], true),
  ...text('a line of a diff', ['--ink'], [[v('--raised'), tint('--ok', 13)], [v('--raised'), tint('--bad', 12)]], true),
  ...text('the header of a hunk', ['--info'], [[v('--raised'), tint('--info', 8)]], true),
  ...text('an added or deleted word', ['--ink'], [[v('--code-bg'), tint('--ok', 20)], [v('--code-bg'), tint('--bad', 18)]], true),

  // A meter's bar against its track.
  ...SHEETS.map((surface) => ({ where: 'the bar of a meter', ink: v('--viz'), on: [v(surface), v('--surface-track')], min: 3, modernOnly: true })),

  ...text('the first card of an empty column, under the pointer', ['--desk-ink'], [[v('--desk'), tint('--desk-ink', 12)]], true),
  // A selected card and the focus outline are drawn in the accent, and have to show.
  ...ACCENT_IDS.flatMap((id) =>
    ['--page', '--raised', '--desk'].map((surface) => ({ where: `the ${id} line round a selected card`, ink: v(`--accent-${id}`), on: [v(surface)], min: 3, modernOnly: true }))
  ),
];
