/**
 * Published themes: colour sets written outside Sakuban, by the author or by an agent working for
 * them, that the interface can wear.
 *
 * A theme file comes from outside the page, so nothing in it is trusted. It can only name a value
 * for each of a fixed list of colour roles, and each value has to be a plain hex colour: there is
 * no CSS, no font, no shadow and no free text that reaches a stylesheet. The page that wears a
 * theme can start agents and adopt their code, so a theme must not be able to hide or disguise
 * what is on it either. Text has to keep a minimum contrast on every surface it is drawn on, and
 * the colours that carry a meaning (succeeded, failed, warning) are not part of a theme at all.
 *
 * The server and the browser both run these checks: the server before it serves a file, the
 * browser before it applies or remembers one.
 */

/** The colours a theme sets, in the order they are written to a file. */
export const THEME_ROLES = [
  'desk',
  'page',
  'panel',
  'raised',
  'code-bg',
  'ink',
  'ink-2',
  'ink-3',
  'rule',
  'rule-strong',
  'chrome',
  'chrome-ink',
  'chrome-ink-2',
  'chrome-ink-3',
  'chrome-rule',
  'accent',
  'accent-ink',
] as const;

export type ThemeRole = (typeof THEME_ROLES)[number];

/** What each role paints. Shown to whoever writes a theme. */
export const THEME_ROLE_NOTES: Record<ThemeRole, string> = {
  desk: 'the surface behind the page, and the canvas of the Columns view',
  page: 'the document sheet',
  panel: 'the margin column and other side panels',
  raised: 'cards, menus and anything that floats above the page',
  'code-bg': 'code blocks and inline code',
  ink: 'body text',
  'ink-2': 'secondary text',
  'ink-3': 'hints and small labels',
  rule: 'hairlines and borders',
  'rule-strong': 'stronger borders, and scrollbars',
  chrome: 'the header and the contents column',
  'chrome-ink': 'text on the header and the contents column',
  'chrome-ink-2': 'secondary text and icons there',
  'chrome-ink-3': 'faint text there',
  'chrome-rule': 'borders there',
  accent: 'the selection, focus rings and primary buttons',
  'accent-ink': 'links and other text in the accent colour',
};

export type ThemeAppearance = 'light' | 'dark';
export type ThemeColors = Record<ThemeRole, string>;

/** The content of a theme file. */
export interface ThemeFile {
  name: string;
  appearance: ThemeAppearance;
  colors: ThemeColors;
}

/** A theme file under the id its filename gives it. */
export interface PublishedTheme extends ThemeFile {
  id: string;
}

/** The theme chosen from outside the page, and a mark that changes every time it is chosen. */
export interface ThemeSelection {
  theme: string;
  generation: string;
}

/** What the server tells the page about themes. */
export interface ThemesSnapshot {
  themes: PublishedTheme[];
  selection: ThemeSelection | null;
}

export const BUILT_IN_THEME_IDS = ['paper', 'ocean', 'dark', 'solarized-dark', 'solarized-light'] as const;
export type BuiltInThemeId = (typeof BUILT_IN_THEME_IDS)[number];

/** Follows the system's light or dark setting. A choice, not a theme. */
export const SYSTEM_THEME = 'system';

/** Ids a published theme may not take: the built-in themes, and words that mean a mode. */
const RESERVED_THEME_IDS: ReadonlySet<string> = new Set([...BUILT_IN_THEME_IDS, SYSTEM_THEME, 'light', 'auto', 'default', 'custom']);

const THEME_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const GENERATION = /^[a-z0-9-]{1,64}$/;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
/**
 * Characters a name may not hold: controls, the invisible ones that hide or reorder text, and
 * halves of a broken pair. Written as code points so that none of them is in this file.
 */
const UNPRINTABLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xd800, 0xdfff],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];

function hasUnprintable(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (UNPRINTABLE_RANGES.some(([from, to]) => code >= from && code <= to)) return true;
  }
  return false;
}

/** `text` with every control and invisible character but the line break replaced, so that it can be printed anywhere. */
export function plainText(text: string): string {
  let out = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    out += character !== '\n' && UNPRINTABLE_RANGES.some(([from, to]) => code >= from && code <= to) ? '?' : character;
  }
  return out;
}

export const THEME_NAME_MAX_LENGTH = 48;

/** How many theme files are read. More than this in the folder are ignored. */
export const MAX_PUBLISHED_THEMES = 32;

export function isBuiltInThemeId(value: unknown): value is BuiltInThemeId {
  return typeof value === 'string' && (BUILT_IN_THEME_IDS as readonly string[]).includes(value);
}

/** An id a theme file can be published under. */
export function isPublishableThemeId(value: unknown): value is string {
  return typeof value === 'string' && THEME_ID.test(value) && !RESERVED_THEME_IDS.has(value);
}

/**
 * The colours with a meaning. A published theme takes them from its appearance and cannot change
 * them, so no theme can make a failure look like a success. These are the values of the built-in
 * paper and dark themes; a test holds them to the stylesheet.
 */
export const STATUS_ROLES = ['ok', 'warn', 'bad', 'info'] as const;
export type StatusRole = (typeof STATUS_ROLES)[number];

export const STATUS_COLORS: Record<ThemeAppearance, Record<StatusRole, string>> = {
  light: { ok: '#2e7d4f', warn: '#a8650a', bad: '#b23a30', info: '#2a6cb0' },
  dark: { ok: '#5fc08a', warn: '#e0a94d', bad: '#ef7f73', info: '#74acec' },
};

/** Complete themes to start from: the built-in paper and dark themes, in the file format. */
export const THEME_TEMPLATES: Record<ThemeAppearance, ThemeFile> = {
  light: {
    name: 'Paper',
    appearance: 'light',
    colors: {
      desk: '#f3efe5',
      page: '#fbf9f3',
      panel: '#f6f3ea',
      raised: '#fffdf8',
      'code-bg': '#f1ece0',
      ink: '#221e18',
      'ink-2': '#575046',
      'ink-3': '#8c8477',
      rule: '#e4ddce',
      'rule-strong': '#cdc4b1',
      chrome: '#efeadf',
      'chrome-ink': '#221e18',
      'chrome-ink-2': '#5c554a',
      'chrome-ink-3': '#8f8778',
      'chrome-rule': '#dcd4c3',
      accent: '#2563eb',
      'accent-ink': '#1d4fc4',
    },
  },
  dark: {
    name: 'Dark',
    appearance: 'dark',
    colors: {
      desk: '#0d0e11',
      page: '#131518',
      panel: '#101216',
      raised: '#1a1d22',
      'code-bg': '#1b1e23',
      ink: '#e8e6e1',
      'ink-2': '#b3b0a8',
      'ink-3': '#7c7971',
      rule: '#24272e',
      'rule-strong': '#353943',
      chrome: '#0f1013',
      'chrome-ink': '#e8e6e1',
      'chrome-ink-2': '#aeaba3',
      'chrome-ink-3': '#77746c',
      'chrome-rule': '#22252b',
      accent: '#6ea5ff',
      'accent-ink': '#8db8ff',
    },
  },
};

// ───────────────────────────── Colour ─────────────────────────────

/** `#abc` or `#aabbcc` in any case, as `#aabbcc` in lower case. Anything else is null. */
export function canonicalHexColor(value: unknown): string | null {
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) return null;
  const digits = value.slice(1).toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits}`;
}

/** A colour as the screen holds it: red, green and blue from 0 to 1, gamma-encoded. */
type Rgb = readonly [number, number, number];

const rgbOf = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toGamma = (value: number): number => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** Relative luminance, as WCAG defines it. */
const luminance = (color: Rgb): number => 0.2126 * toLinear(color[0]) + 0.7152 * toLinear(color[1]) + 0.0722 * toLinear(color[2]);

function ratioOf(first: Rgb, second: Rgb): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** WCAG contrast ratio of two canonical hex colours: 1 for the same colour, 21 for black on white. */
export function contrastRatio(first: string, second: string): number {
  return ratioOf(rgbOf(first), rgbOf(second));
}

function toOklab(color: Rgb): Rgb {
  const [r, g, b] = [toLinear(color[0]), toLinear(color[1]), toLinear(color[2])];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromOklab(lab: Rgb): Rgb {
  const l = (lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2]) ** 3;
  const m = (lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2]) ** 3;
  const s = (lab[0] - 0.0894841775 * lab[1] - 1.291485548 * lab[2]) ** 3;
  return [
    clamp(toGamma(clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s))),
    clamp(toGamma(clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s))),
    clamp(toGamma(clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))),
  ];
}

/** `color-mix(in oklab, first share, second)` for two opaque colours. */
function mix(first: Rgb, share: number, second: Rgb): Rgb {
  const [a, b] = [toOklab(first), toOklab(second)];
  return fromOklab([a[0] * share + b[0] * (1 - share), a[1] * share + b[1] * (1 - share), a[2] * share + b[2] * (1 - share)]);
}

/** A colour at `alpha` laid over an opaque one, which is what `color-mix(in oklab, colour alpha, transparent)` is as a background. */
function paintOver(wash: Rgb, alpha: number, base: Rgb): Rgb {
  return [wash[0] * alpha + base[0] * (1 - alpha), wash[1] * alpha + base[1] * (1 - alpha), wash[2] * alpha + base[2] * (1 - alpha)];
}

const ON_ACCENT_LIGHT = '#ffffff';
const ON_ACCENT_DARK = '#0b0d12';

/**
 * The text colour for a button filled with `accent`. White or near-black, whichever reads better;
 * pure black when neither reaches 4.5:1, which black then always does.
 */
export function textOnAccent(accent: string): string {
  const light = contrastRatio(ON_ACCENT_LIGHT, accent);
  const dark = contrastRatio(ON_ACCENT_DARK, accent);
  if (Math.max(light, dark) < 4.5) return '#000000';
  return light >= dark ? ON_ACCENT_LIGHT : ON_ACCENT_DARK;
}

// ───────────────────────────── What the stylesheet paints ─────────────────────────────

/**
 * Text is not only drawn on the surfaces a theme names. The stylesheet lays washes over them (a
 * removed word in a diff, the selection, a hovered row) and blends new ones from them (the cards of
 * the Columns view). A theme could pass on every named surface and still make text vanish on a
 * blended one, so the blends are worked out here exactly as the stylesheet works them out, and text
 * is held to a minimum on each.
 *
 * These are the strongest wash of each colour that `src/index.css` lays under text, as
 * `color-mix(in oklab, <colour> N%, transparent)`. A test holds this list and the blends below to
 * the stylesheet: a new or stronger blend there fails until it is accounted for here.
 */
export const PAINTED_WASHES = { ink: 0.09, ok: 0.2, bad: 0.18, info: 0.08, accent: 0.28, 'chrome-ink': 0.13 } as const;

/** The opaque blends of the Columns view and the accent, as shares of the first colour. */
export const PAINTED_BLENDS = { accentWash: 0.11, accentHover: 0.88, canvas: 0.84, litCard: 0.86, nearCard: 0.52, farCard: 0.26, hoveredCard: 0.84, farCardText: 0.66, canvasLabel: 0.72, trail: 0.9 } as const;

export type ContrastTier = 'body' | 'link' | 'other' | 'faint';

/**
 * The least contrast text may have: on a surface the theme names, and on one the stylesheet blends.
 * 4.5:1 and 3:1 are WCAG's minimums for body text and for large text and marks. The faintest labels
 * may go a little lower, as they do in the built-in themes, and a blend takes some contrast away
 * from whatever is on it; nothing may fall below 2:1 anywhere.
 */
export const CONTRAST_MINIMUMS: Record<ContrastTier, { plain: number; blended: number }> = {
  body: { plain: 4.5, blended: 3 },
  link: { plain: 4.5, blended: 2 },
  other: { plain: 3, blended: 2 },
  faint: { plain: 2.5, blended: 2 },
};

/**
 * The accents a reader can choose in place of the theme's own, as `[data-accent]` sets them in
 * the stylesheet for a light and for a dark theme. A test holds these to the stylesheet.
 */
export const READER_ACCENTS: Record<ThemeAppearance, Record<string, { accent: string; ink: string }>> = {
  light: {
    emerald: { accent: '#0f8a5f', ink: '#0b6e4b' },
    violet: { accent: '#7048e8', ink: '#5a36c9' },
    amber: { accent: '#b8640a', ink: '#8f4c05' },
  },
  dark: {
    emerald: { accent: '#4fd1a1', ink: '#74dcb6' },
    violet: { accent: '#a78bfa', ink: '#bda8fc' },
    amber: { accent: '#e6a23c', ink: '#f0b860' },
  },
};

/** The accent where it is a mark and not text: the selection edge, the focus ring, a running dot. */
export const MARK_MINIMUM = 3;

/**
 * Text the reader has selected sits on a wash of the accent for as long as they hold the selection,
 * over whatever was under it already. It is theirs to make and plain to see, so it is held only to
 * not vanishing: to what the built-in dark theme gives its faintest text with every accent.
 */
export const SELECTION_MINIMUM = 1.4;

export interface ContrastFinding {
  text: string;
  on: string;
  ratio: number;
  min: number;
  /** True when the surface is one the stylesheet blends rather than one the theme names. */
  blended: boolean;
  verdict: 'ok' | 'low' | 'refused';
}

interface Painted {
  name: string;
  color: Rgb;
}

interface PaintedText extends Painted {
  tier: ContrastTier;
  /** Below this on a named surface the theme is accepted with a warning. */
  aim: number;
}

/** The named surfaces of the page, in the order they are reported. */
export const PAGE_SURFACES = ['page', 'panel', 'raised', 'code-bg', 'desk'] as const;

/**
 * The contrast of every pairing of text and surface the interface can paint with these colours.
 * Every text colour of the page is measured on every surface of the page, named or blended, rather
 * than only where the stylesheet happens to put it today.
 */
export function measureContrast(appearance: ThemeAppearance, colors: ThemeColors): ContrastFinding[] {
  return paint(appearance, colors).findings;
}

const hexOf = (color: Rgb): string => `#${color.map((channel) => Math.round(clamp(channel) * 255).toString(16).padStart(2, '0')).join('')}`;

/**
 * The colour of every surface and every text the interface paints with these colours, by the name
 * `measureContrast` reports it under. For checking this arithmetic against a browser's.
 */
export function paintedColors(appearance: ThemeAppearance, colors: ThemeColors): Record<string, string> {
  return paint(appearance, colors).painted;
}

function paint(appearance: ThemeAppearance, colors: ThemeColors): { findings: ContrastFinding[]; painted: Record<string, string> } {
  const of = (role: ThemeRole): Rgb => rgbOf(colors[role]);
  const status = STATUS_ROLES.map((role): PaintedText => ({ name: role, color: rgbOf(STATUS_COLORS[appearance][role]), tier: 'other', aim: 0 }));
  const statusColor = (role: StatusRole): Rgb => rgbOf(STATUS_COLORS[appearance][role]);
  const ink = of('ink');
  const accent = of('accent');
  const washes = PAINTED_WASHES;
  const blends = PAINTED_BLENDS;

  const findings: ContrastFinding[] = [];
  const painted: Record<string, string> = {};
  const measure = (text: Painted, surface: Painted, min: number, aim: number, blended: boolean): void => {
    painted[text.name] = hexOf(text.color);
    painted[surface.name] = hexOf(surface.color);
    const ratio = ratioOf(text.color, surface.color);
    findings.push({ text: text.name, on: surface.name, ratio, min, blended, verdict: ratio < min ? 'refused' : ratio < aim ? 'low' : 'ok' });
  };

  // ── The page: document, margin, cards, code and the desk behind them.
  const pageTexts: PaintedText[] = [
    { name: 'ink', color: ink, tier: 'body', aim: 0 },
    { name: 'ink-2', color: of('ink-2'), tier: 'other', aim: 4.5 },
    { name: 'ink-3', color: of('ink-3'), tier: 'faint', aim: 3 },
    ...status,
  ];
  const pagePlain: Painted[] = PAGE_SURFACES.map((role) => ({ name: role, color: of(role) }));

  // The Columns view, as `.gcanvas-frame` and `.dark .gcanvas-frame` build it.
  const canvas = appearance === 'light' ? mix(of('desk'), blends.canvas, ink) : of('desk');
  const lit = appearance === 'light' ? of('raised') : mix(of('raised'), blends.litCard, ink);
  const near = mix(lit, blends.nearCard, canvas);
  const far = mix(lit, blends.farCard, canvas);
  const cards: Painted[] = [
    { name: 'a lit Columns card', color: lit },
    { name: 'a near Columns card', color: near },
    { name: 'a hovered Columns card', color: mix(lit, blends.hoveredCard, canvas) },
    { name: 'a far Columns card', color: far },
    { name: 'the Columns trail', color: paintOver(of('raised'), blends.trail, canvas) },
  ];

  // Washes over the named surfaces: a hovered row or button, and the highlights of a diff.
  const washed: Painted[] = [];
  for (const surface of pagePlain) {
    washed.push(
      { name: `${surface.name} under a hover wash`, color: paintOver(ink, washes.ink, surface.color) },
      { name: `${surface.name} under an added-text wash`, color: paintOver(statusColor('ok'), washes.ok, surface.color) },
      { name: `${surface.name} under a removed-text wash`, color: paintOver(statusColor('bad'), washes.bad, surface.color) },
      { name: `${surface.name} under a diff-heading wash`, color: paintOver(statusColor('info'), washes.info, surface.color) }
    );
  }
  // Cards carry no diff. What is laid over them is the hover wash: under a button, or under code, which is in the card's own ink.
  const washedCards: Painted[] = cards.slice(0, 3).map((card) => ({ name: `${card.name} under a hover wash`, color: paintOver(ink, washes.ink, card.color) }));
  const pageBlended: Painted[] = [...washed, ...washedCards, ...cards];

  for (const text of pageTexts) {
    const minimum = CONTRAST_MINIMUMS[text.tier];
    for (const surface of pagePlain) measure(text, surface, minimum.plain, text.aim, false);
    for (const surface of pageBlended) measure(text, surface, minimum.blended, 0, true);
  }

  // Text the Columns view blends for itself: labels on the canvas, and the dimmed text of far cards.
  const label: Painted = { name: 'a Columns label', color: appearance === 'light' ? mix(ink, blends.canvasLabel, canvas) : of('ink-3') };
  const canvasSurface: Painted = { name: 'the Columns canvas', color: canvas };
  const dimmed: Painted = { name: 'the dimmed text', color: mix(ink, blends.farCardText, far) };
  const farCard: Painted = { name: 'a far Columns card', color: far };
  measure(label, canvasSurface, CONTRAST_MINIMUMS.faint.plain, 0, true);
  measure(dimmed, farCard, CONTRAST_MINIMUMS.faint.plain, 0, true);

  // ── The header and the contents column.
  const chrome: Painted = { name: 'chrome', color: of('chrome') };
  const chromeTexts: PaintedText[] = [
    { name: 'chrome-ink', color: of('chrome-ink'), tier: 'body', aim: 0 },
    { name: 'chrome-ink-2', color: of('chrome-ink-2'), tier: 'other', aim: 4.5 },
    { name: 'chrome-ink-3', color: of('chrome-ink-3'), tier: 'faint', aim: 3 },
    // The mark of a draft section in the contents column is drawn in ink-3.
    { name: 'ink-3', color: of('ink-3'), tier: 'faint', aim: 0 },
    ...status,
  ];
  const chromePressed: Painted = { name: 'chrome under a pressed wash', color: paintOver(of('chrome-ink'), washes['chrome-ink'], chrome.color) };
  for (const text of chromeTexts) {
    const minimum = CONTRAST_MINIMUMS[text.tier];
    measure(text, chrome, minimum.plain, text.aim, false);
    measure(text, chromePressed, minimum.blended, 0, true);
  }

  // ── The accent: the theme's own, and each one the reader can put in its place. A theme has to
  // work with all of them, because the choice is the reader's and the surfaces are the theme's.
  const accents: Array<{ note: string; accent: Rgb; link: Rgb }> = [
    { note: '', accent, link: of('accent-ink') },
    ...Object.entries(READER_ACCENTS[appearance]).map(([name, pair]) => ({ note: ` (the reader's ${name} accent)`, accent: rgbOf(pair.accent), link: rgbOf(pair.ink) })),
  ];
  for (const { note, accent: fill, link } of accents) {
    const linkText: PaintedText = { name: `accent-ink${note}`, color: link, tier: 'link', aim: 0 };
    const accentWash: Painted = { name: `the accent wash${note}`, color: mix(fill, blends.accentWash, of('page')) };
    // The reader's own selection is a wash of the accent over whatever they selected, and that can
    // be text that already has a wash under it: a removed word in a diff, a hovered row.
    const underSelection = (surface: Painted): Painted => ({ name: `${surface.name} under the selection${note}`, color: paintOver(fill, washes.accent, surface.color) });
    const selected: Painted[] = [...pagePlain, ...washed, ...cards, accentWash].map(underSelection);

    for (const surface of pagePlain) measure(linkText, surface, CONTRAST_MINIMUMS.link.plain, 0, false);
    for (const surface of pageBlended) measure(linkText, surface, CONTRAST_MINIMUMS.link.blended, 0, true);
    for (const text of [...pageTexts, linkText]) {
      measure(text, accentWash, CONTRAST_MINIMUMS[text.tier].blended, 0, true);
      for (const surface of selected) measure(text, surface, SELECTION_MINIMUM, 0, true);
    }
    // The contents column can be selected as well, pressed row or not.
    for (const surface of [chrome, chromePressed]) {
      for (const text of chromeTexts) measure(text, underSelection(surface), SELECTION_MINIMUM, 0, true);
    }
    // Selected code in a card is the card's ink over its own wash; the texts the Columns view blends can be selected too.
    for (const card of washedCards) measure(pageTexts[0], underSelection(card), SELECTION_MINIMUM, 0, true);
    measure(label, underSelection(canvasSurface), SELECTION_MINIMUM, 0, true);
    measure(dimmed, underSelection(farCard), SELECTION_MINIMUM, 0, true);
    // As a mark, on every named surface.
    for (const surface of [...pagePlain, chrome]) measure({ name: `accent${note}`, color: fill }, surface, MARK_MINIMUM, 0, false);
  }

  // The fill of a primary button, with the text chosen for it. Under one of the reader's accents the
  // stylesheet's own pairing applies, which is the same for every theme.
  const onAccent: Painted = { name: 'the text on a button', color: rgbOf(textOnAccent(colors.accent)) };
  measure(onAccent, { name: 'accent', color: accent }, CONTRAST_MINIMUMS.body.plain, 0, false);
  measure(onAccent, { name: 'accent under a hover blend', color: mix(accent, blends.accentHover, ink) }, CONTRAST_MINIMUMS.body.blended, 0, true);

  return { findings, painted };
}

const isStatus = (role: string): role is StatusRole => (STATUS_ROLES as readonly string[]).includes(role);

// ───────────────────────────── Checking a file ─────────────────────────────

export interface ThemeCheck {
  /** The theme, with its colours in canonical form. Null when the file is refused. */
  theme: ThemeFile | null;
  /** Why the file is refused. Empty when it is accepted. */
  errors: string[];
  /** Accepted, but worth knowing. */
  warnings: string[];
  /** Present when every colour could be read. */
  contrast: ContrastFinding[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

const FILE_KEYS = ['version', 'name', 'appearance', 'colors'];
/** Things a theme file might be expected to carry and does not. */
const UNSUPPORTED_KEYS: Record<string, string> = {
  css: 'A theme carries colours only: it cannot add CSS.',
  style: 'A theme carries colours only: it cannot add CSS.',
  styles: 'A theme carries colours only: it cannot add CSS.',
  fonts: 'A theme cannot change fonts.',
  font: 'A theme cannot change fonts.',
  shadows: 'A theme cannot change shadows.',
  variants: 'A theme has one appearance. Publish a light and a dark theme as two files.',
  id: 'The id of a theme is its filename, not a field.',
};

/**
 * Field names to quote back to whoever wrote the file. The file may not be a theme at all, and the
 * message may be read by someone who could not read the file, so only a few names are quoted and
 * only ones that look like the name of a field.
 */
function namesOf(keys: string[]): string {
  const plain = keys.filter((key) => /^[A-Za-z_-][A-Za-z0-9_-]{0,23}$/.test(key)).slice(0, 6);
  const rest = keys.length - plain.length;
  const quoted = plain.map((key) => `"${key}"`).join(', ');
  if (plain.length === 0) return `${rest} ${rest === 1 ? 'field' : 'fields'}`;
  return rest > 0 ? `${quoted} and ${rest} more` : quoted;
}

const ratioText = (ratio: number): string => `${(Math.floor(ratio * 100) / 100).toFixed(2)}:1`;

/**
 * Decides whether `input`, the parsed content of a theme file, is a theme Sakuban will wear.
 * Never throws, and never returns anything from `input` except the checked name, appearance and
 * colours: an unknown field is a reason to refuse the file, not something to carry along.
 */
export function checkThemeFile(input: unknown): ThemeCheck {
  const errors: string[] = [];
  const refused = (): ThemeCheck => ({ theme: null, errors, warnings: [], contrast: [] });

  if (!isRecord(input)) {
    errors.push('A theme file is a JSON object with "name", "appearance" and "colors".');
    return refused();
  }

  // A file that is not a theme at all may have any number of fields: name a few, not all of them.
  const extra = Object.keys(input).filter((key) => !FILE_KEYS.includes(key));
  for (const reason of new Set(extra.filter((key) => Object.hasOwn(UNSUPPORTED_KEYS, key)).map((key) => UNSUPPORTED_KEYS[key]))) errors.push(reason);
  const strangers = extra.filter((key) => !Object.hasOwn(UNSUPPORTED_KEYS, key));
  if (strangers.length > 0) errors.push(`${namesOf(strangers)}: not part of a theme file. Its fields are name, appearance and colors.`);

  if (Object.hasOwn(input, 'version') && input.version !== 1) {
    errors.push('"version" can only be 1.');
  }

  let name: string | null = null;
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    errors.push('"name" is missing. Give the theme a short name, such as "Nightfall".');
  } else if (input.name.trim().length > THEME_NAME_MAX_LENGTH) {
    errors.push(`"name" is longer than ${THEME_NAME_MAX_LENGTH} characters.`);
  } else if (hasUnprintable(input.name)) {
    errors.push('"name" has control or invisible characters in it.');
  } else {
    name = input.name.trim();
  }

  let appearance: ThemeAppearance | null = null;
  if (input.appearance === 'light' || input.appearance === 'dark') {
    appearance = input.appearance;
  } else {
    errors.push('"appearance" must be "light" or "dark".');
  }

  let colors: ThemeColors | null = null;
  if (!isRecord(input.colors)) {
    errors.push(`"colors" is missing. It needs a hex colour for each of: ${THEME_ROLES.join(', ')}.`);
  } else {
    const given = input.colors;
    const unknown = Object.keys(given).filter((key) => !(THEME_ROLES as readonly string[]).includes(key));
    if (unknown.length > 0) errors.push(`colors has names that are not roles: ${namesOf(unknown)}. The roles are: ${THEME_ROLES.join(', ')}.`);
    const read: Partial<ThemeColors> = {};
    const missing: string[] = [];
    for (const role of THEME_ROLES) {
      if (!Object.hasOwn(given, role)) {
        missing.push(role);
        continue;
      }
      const color = canonicalHexColor(given[role]);
      if (color === null) {
        errors.push(`colors.${role} must be a hex colour such as "#1a1b26". Nothing else is accepted, not a colour name, rgb() or a variable.`);
      } else {
        read[role] = color;
      }
    }
    if (missing.length > 0) errors.push(`colors is missing: ${missing.join(', ')}. A theme sets every role.`);
    if (THEME_ROLES.every((role) => read[role] !== undefined)) colors = read as ThemeColors;
  }

  // Contrast needs every colour and the appearance; it is reported even when something else is wrong.
  let contrast: ContrastFinding[] = [];
  const warnings: string[] = [];
  if (colors && appearance) {
    // The appearance picks the status colours, the scrollbars and the native controls, so it has to be the true one.
    const pageIsLighter = luminance(rgbOf(colors.page)) > luminance(rgbOf(colors.ink));
    if (pageIsLighter !== (appearance === 'light')) {
      errors.push(`"appearance" is "${appearance}", but the page is ${pageIsLighter ? 'lighter' : 'darker'} than its text. Use "${pageIsLighter ? 'light' : 'dark'}".`);
    }
    contrast = measureContrast(appearance, colors);
    // On a surface the theme names, each pairing that fails is named.
    for (const finding of contrast) {
      if (finding.blended) continue;
      const pair = `${finding.text} on ${finding.on}`;
      if (finding.verdict === 'refused') {
        errors.push(`${pair} has a contrast of ${ratioText(finding.ratio)} and needs at least ${finding.min}:1.`);
      } else if (finding.verdict === 'low') {
        warnings.push(`${pair} has a contrast of ${ratioText(finding.ratio)}. It is accepted, but faint.`);
      }
    }
    // On the surfaces the stylesheet blends there are many pairings: one line for each text, naming the worst.
    const worst = new Map<string, { count: number; finding: ContrastFinding }>();
    for (const finding of contrast) {
      if (!finding.blended || finding.verdict !== 'refused') continue;
      const seen = worst.get(finding.text);
      if (!seen) worst.set(finding.text, { count: 1, finding });
      else worst.set(finding.text, { count: seen.count + 1, finding: finding.ratio / finding.min < seen.finding.ratio / seen.finding.min ? finding : seen.finding });
    }
    for (const [text, { count, finding }] of worst) {
      errors.push(
        `${text} is too faint on ${count === 1 ? 'a blended surface' : `${count} blended surfaces`} (diff highlights, the selection, hover, Columns cards). The worst is ${finding.on}: ${ratioText(finding.ratio)}, and it needs at least ${finding.min}:1.`
      );
    }
    if (contrast.some((finding) => finding.verdict === 'refused' && isStatus(finding.text))) {
      errors.push(
        `ok, warn, bad and info are not part of a theme: a ${appearance} theme always uses ${STATUS_ROLES.map((role) => STATUS_COLORS[appearance][role]).join(', ')}. Its surfaces have to be ${appearance} enough for those to show.`
      );
    }
  }

  if (errors.length > 0 || name === null || appearance === null || colors === null) return { theme: null, errors, warnings: [], contrast };
  return { theme: { name, appearance, colors }, errors: [], warnings, contrast };
}

/** A theme as the server sends it: a checked file plus its id. Null unless all of it holds. */
export function parsePublishedTheme(input: unknown): PublishedTheme | null {
  if (!isRecord(input) || !isPublishableThemeId(input.id)) return null;
  const { id, ...file } = input;
  const { theme } = checkThemeFile(file);
  return theme ? { id, ...theme } : null;
}

/** The ids a selection may name: a built-in theme, the system choice, or a publishable id. */
export function isSelectableThemeId(value: unknown): value is string {
  return value === SYSTEM_THEME || isBuiltInThemeId(value) || isPublishableThemeId(value);
}

export function parseThemeSelection(input: unknown): ThemeSelection | null {
  if (!isRecord(input)) return null;
  const { theme, generation } = input;
  if (!isSelectableThemeId(theme) || typeof generation !== 'string' || !GENERATION.test(generation)) return null;
  return { theme, generation };
}

/** What the server answered, with everything that does not check out dropped. */
export function parseThemesSnapshot(input: unknown): ThemesSnapshot {
  if (!isRecord(input)) return { themes: [], selection: null };
  const themes: PublishedTheme[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(input.themes) ? input.themes.slice(0, MAX_PUBLISHED_THEMES) : []) {
    const theme = parsePublishedTheme(entry);
    if (theme && !seen.has(theme.id)) {
      seen.add(theme.id);
      themes.push(theme);
    }
  }
  return { themes, selection: parseThemeSelection(input.selection) };
}

/** The text of a theme file: every role, in order, colours in canonical form. */
export function serializeThemeFile(theme: ThemeFile): string {
  const colors: Record<string, string> = {};
  for (const role of THEME_ROLES) colors[role] = theme.colors[role];
  return `${JSON.stringify({ version: 1, name: theme.name, appearance: theme.appearance, colors }, null, 2)}\n`;
}
