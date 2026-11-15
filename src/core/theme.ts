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

/** Relative luminance of a canonical hex colour, as WCAG defines it. */
function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio of two canonical hex colours: 1 for the same colour, 21 for black on white. */
export function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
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

// ───────────────────────────── Contrast rules ─────────────────────────────

export interface ContrastRule {
  text: ThemeRole | StatusRole;
  on: ThemeRole[];
  /** Below this the theme is refused. */
  min: number;
  /** Below this the theme is accepted with a warning. */
  aim: number;
}

/**
 * Every pairing of a text colour and a surface the interface draws it on. The minimums are WCAG's
 * 4.5:1 for body text and 3:1 for larger or secondary text and for marks that are not text; the
 * faintest labels may go down to 2:1, which is where the built-in themes already are.
 */
export const CONTRAST_RULES: readonly ContrastRule[] = [
  { text: 'ink', on: ['page', 'panel', 'raised', 'code-bg', 'desk'], min: 4.5, aim: 7 },
  { text: 'ink-2', on: ['page', 'panel', 'raised'], min: 3, aim: 4.5 },
  { text: 'ink-3', on: ['page', 'panel', 'raised'], min: 2, aim: 3 },
  { text: 'chrome-ink', on: ['chrome'], min: 4.5, aim: 7 },
  { text: 'chrome-ink-2', on: ['chrome'], min: 3, aim: 4.5 },
  { text: 'chrome-ink-3', on: ['chrome'], min: 2, aim: 3 },
  { text: 'accent-ink', on: ['page', 'panel', 'raised'], min: 4.5, aim: 4.5 },
  // Not text: the selection edge, the focus ring and the mark under a tab, wherever those appear.
  { text: 'accent', on: ['page', 'panel', 'raised', 'chrome'], min: 3, aim: 3 },
  ...STATUS_ROLES.map((status): ContrastRule => ({ text: status, on: ['page', 'panel', 'raised', 'chrome'], min: 3, aim: 3 })),
];

export interface ContrastFinding {
  text: string;
  on: string;
  ratio: number;
  min: number;
  verdict: 'ok' | 'low' | 'refused';
}

const isStatus = (role: string): role is StatusRole => (STATUS_ROLES as readonly string[]).includes(role);

/** The contrast of every pairing the rules name, for a complete set of canonical colours. */
export function measureContrast(appearance: ThemeAppearance, colors: ThemeColors): ContrastFinding[] {
  const findings: ContrastFinding[] = [];
  for (const rule of CONTRAST_RULES) {
    const text = isStatus(rule.text) ? STATUS_COLORS[appearance][rule.text] : colors[rule.text];
    for (const surface of rule.on) {
      const ratio = contrastRatio(text, colors[surface]);
      findings.push({ text: rule.text, on: surface, ratio, min: rule.min, verdict: ratio < rule.min ? 'refused' : ratio < rule.aim ? 'low' : 'ok' });
    }
  }
  return findings;
}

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
    const pageIsLighter = luminance(colors.page) > luminance(colors.ink);
    if (pageIsLighter !== (appearance === 'light')) {
      errors.push(`"appearance" is "${appearance}", but the page is ${pageIsLighter ? 'lighter' : 'darker'} than its text. Use "${pageIsLighter ? 'light' : 'dark'}".`);
    }
    contrast = measureContrast(appearance, colors);
    for (const finding of contrast) {
      const pair = `${finding.text} on ${finding.on}`;
      if (finding.verdict === 'refused') {
        errors.push(`${pair} has a contrast of ${ratioText(finding.ratio)} and needs at least ${finding.min}:1.`);
      } else if (finding.verdict === 'low') {
        warnings.push(`${pair} has a contrast of ${ratioText(finding.ratio)}. It is accepted, but faint.`);
      }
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
