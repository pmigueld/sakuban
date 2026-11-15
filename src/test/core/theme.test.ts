// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_THEME_IDS,
  CONTRAST_MINIMUMS,
  MAX_PUBLISHED_THEMES,
  PAGE_SURFACES,
  PAINTED_BLENDS,
  PAINTED_WASHES,
  READER_ACCENTS,
  SELECTION_MINIMUM,
  STATUS_COLORS,
  STATUS_ROLES,
  THEME_ROLES,
  THEME_ROLE_NOTES,
  THEME_TEMPLATES,
  canonicalHexColor,
  checkThemeFile,
  contrastRatio,
  isPublishableThemeId,
  isSelectableThemeId,
  measureContrast,
  paintedColors,
  parsePublishedTheme,
  plainText,
  parseThemeSelection,
  parseThemesSnapshot,
  serializeThemeFile,
  textOnAccent,
  type ThemeAppearance,
  type ThemeFile,
} from '../../core/theme';

/** A copy of a complete theme that a test may change. Plain JSON, as a parsed file is. */
const file = (appearance: ThemeAppearance = 'dark'): Record<string, any> => JSON.parse(serializeThemeFile(THEME_TEMPLATES[appearance]));

/** The same, with some colours replaced. */
const withColors = (colors: Record<string, unknown>, appearance: ThemeAppearance = 'dark') => {
  const theme = file(appearance);
  Object.assign(theme.colors, colors);
  return theme;
};

/** The custom properties each built-in theme sets in the stylesheet. */
function stylesheetThemes(): Record<string, Record<string, string>> {
  const css = readFileSync(join(import.meta.dirname, '../../index.css'), 'utf8');
  const themes: Record<string, Record<string, string>> = {};
  for (const block of css.matchAll(/\.theme-([a-z-]+) \{([^}]*)\}/g)) {
    if (!(BUILT_IN_THEME_IDS as readonly string[]).includes(block[1])) continue;
    const values: Record<string, string> = {};
    for (const declaration of block[2].matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) values[declaration[1]] = declaration[2].trim();
    themes[block[1]] = values;
  }
  return themes;
}

describe('a theme file that is accepted', () => {
  it('both templates are complete themes that pass every check', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const check = checkThemeFile(file(appearance));
      expect(check.errors).toEqual([]);
      expect(check.theme).toEqual(THEME_TEMPLATES[appearance]);
      expect(check.contrast.every((finding) => finding.verdict !== 'refused')).toBe(true);
    }
  });

  it('writes colours in one form, whatever form they came in', () => {
    const check = checkThemeFile(withColors({ ink: '#FFF', accent: '#6EA5FF' }));
    expect(check.theme?.colors.ink).toBe('#ffffff');
    expect(check.theme?.colors.accent).toBe('#6ea5ff');
  });

  it('trims the name and needs no version', () => {
    const theme = file();
    delete theme.version;
    theme.name = '  Nightfall  ';
    expect(checkThemeFile(theme).theme?.name).toBe('Nightfall');
  });

  it('returns only what it checked, in a new object', () => {
    const input = file();
    const check = checkThemeFile(input);
    expect(Object.keys(check.theme!)).toEqual(['name', 'appearance', 'colors']);
    expect(Object.keys(check.theme!.colors)).toEqual([...THEME_ROLES]);
    expect(check.theme!.colors).not.toBe(input.colors);
  });

  it('survives a round trip through its own file format', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const text = serializeThemeFile(THEME_TEMPLATES[appearance]);
      expect(checkThemeFile(JSON.parse(text)).theme).toEqual(THEME_TEMPLATES[appearance]);
    }
  });

  it('warns about text that is accepted but faint', () => {
    // The built-in paper theme itself: the faintest text on its header is just under 3:1.
    const check = checkThemeFile(file('light'));
    expect(check.theme).not.toBeNull();
    expect(check.warnings).toEqual(['chrome-ink-3 on chrome has a contrast of 2.96:1. It is accepted, but faint.']);
  });

  it('describes every role', () => {
    for (const role of THEME_ROLES) expect(THEME_ROLE_NOTES[role].length).toBeGreaterThan(0);
  });
});

describe('a theme file that is refused', () => {
  it.each([
    ['null', null],
    ['a string', '{"name":"x"}'],
    ['a number', 7],
    ['an array', [file()]],
  ])('%s is not a theme', (_label, input) => {
    const check = checkThemeFile(input);
    expect(check.theme).toBeNull();
    expect(check.errors.length).toBeGreaterThan(0);
  });

  it('an object that is not a plain one is not a theme', () => {
    class Sneaky {
      name = 'x';
    }
    expect(checkThemeFile(new Sneaky()).theme).toBeNull();
    expect(checkThemeFile(Object.assign(Object.create({ appearance: 'dark' }), file())).theme).toBeNull();
  });

  it.each(['css', 'style', 'styles', 'fonts', 'shadows', 'variants', 'id'])('a "%s" field refuses the whole file', (key) => {
    const theme = file();
    theme[key] = key === 'css' ? 'body{display:none}' : {};
    const check = checkThemeFile(theme);
    expect(check.theme).toBeNull();
    expect(check.errors.length).toBe(1);
  });

  it('any other unknown field refuses the file, naming a few of them at most', () => {
    const theme = file();
    for (let index = 0; index < 40; index++) theme[`extra${index}`] = index;
    const check = checkThemeFile(theme);
    expect(check.theme).toBeNull();
    expect(check.errors).toHaveLength(1);
    expect(check.errors[0]).toContain('"extra0"');
    expect(check.errors[0]).not.toContain('"extra9"');
    expect(check.errors[0]).toContain('and 34 more');
  });

  it('does not quote back a field name that does not look like one', () => {
    const theme = file();
    theme['ghp_0123456789abcdefghijklmnopqrstuvwxyz'] = 1;
    theme['two words'] = 1;
    theme.colors['sk-live-0123456789abcdefghijklmnop'] = '#000000';
    const errors = checkThemeFile(theme).errors.join(' ');
    expect(errors).not.toContain('ghp_');
    expect(errors).not.toContain('two words');
    expect(errors).not.toContain('sk-live');
    expect(errors).toContain('2 fields');
    expect(errors).toContain('1 field');
  });

  it('a "__proto__" field is an unknown field, not a way in', () => {
    const theme = JSON.parse(`{"__proto__": {"polluted": true}, "name": "x", "appearance": "dark", "colors": ${JSON.stringify(file().colors)}}`);
    const check = checkThemeFile(theme);
    expect(check.theme).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each([
    ['a colour name', 'red'],
    ['rgb()', 'rgb(0 0 0)'],
    ['a variable', 'var(--ink)'],
    ['a url', 'url(https://example.com/x.png)'],
    ['a colour followed by more CSS', '#ffffff; background: url(https://example.com)'],
    ['a colour with a closing brace', '#ffffff} body { display: none'],
    ['transparency', '#ffffff80'],
    ['four digits', '#ffff'],
    ['two digits', '#ff'],
    ['no hash', 'ffffff'],
    ['a trailing space', '#ffffff '],
    ['a trailing newline', '#ffffff\n'],
    ['a number', 0xffffff],
    ['an array', ['#ffffff']],
    ['an object', { value: '#ffffff' }],
    ['null', null],
    ['an empty string', ''],
  ])('a colour given as %s is refused', (_label, value) => {
    const check = checkThemeFile(withColors({ ink: value }));
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('colors.ink'))).toBe(true);
    expect(canonicalHexColor(value)).toBeNull();
  });

  it('a missing role is refused: a theme sets every one', () => {
    const theme = file();
    delete theme.colors['chrome-rule'];
    delete theme.colors.desk;
    const check = checkThemeFile(theme);
    expect(check.theme).toBeNull();
    expect(check.errors.join(' ')).toContain('colors is missing: desk, chrome-rule');
  });

  it.each(['ok', 'warn', 'bad', 'info', 'viz', 'sheet-shadow', 'pop-shadow', 'chrome-hover', 'accent-on', 'font-sans', '--ink', 'color-scheme'])(
    'a "%s" colour is refused: it is not a role a theme may set',
    (role) => {
      const check = checkThemeFile(withColors({ [role]: '#ff0000' }));
      expect(check.theme).toBeNull();
      expect(check.errors.join(' ')).toContain(`"${role}"`);
    }
  );

  it.each(['system', 'Dark', '', undefined, ['dark']])('appearance %j is refused', (appearance) => {
    const theme = file();
    theme.appearance = appearance;
    expect(checkThemeFile(theme).theme).toBeNull();
  });

  it('version must be 1 when given', () => {
    const theme = file();
    theme.version = 2;
    expect(checkThemeFile(theme).theme).toBeNull();
  });

  it.each([
    ['missing', undefined],
    ['empty', '   '],
    ['not text', 12],
    ['too long', 'n'.repeat(49)],
    ['holding a line break', 'Night\nfall'],
    ['holding a control character', `Night${String.fromCodePoint(0x1b)}[31mfall`],
    ['holding a right-to-left override', `Night${String.fromCodePoint(0x202e)}fall`],
    ['holding a zero-width space', `Night${String.fromCodePoint(0x200b)}fall`],
    ['holding an invisible tag', `Night${String.fromCodePoint(0xe0041)}fall`],
    ['holding half a surrogate pair', `Night${String.fromCharCode(0xd83d)}fall`],
  ])('a name that is %s is refused', (_label, name) => {
    const theme = file();
    theme.name = name;
    expect(checkThemeFile(theme).theme).toBeNull();
  });

  it('a name may hold letters of any script and emoji', () => {
    const theme = file();
    theme.name = `${String.fromCodePoint(0x7b56, 0x76e4)} Nightfall ${String.fromCodePoint(0x1f319)}`;
    expect(checkThemeFile(theme).theme?.name).toBe(theme.name);
  });
});

describe('contrast', () => {
  it('measures the same as WCAG: 1 for one colour, 21 for black on white', () => {
    expect(contrastRatio('#777777', '#777777')).toBe(1);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });

  it('refuses text that cannot be read on its surface', () => {
    const check = checkThemeFile(withColors({ ink: '#131518' }));
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('ink on page has a contrast of 1.00:1 and needs at least 4.5:1'))).toBe(true);
    // The figures are still reported, so whoever wrote the file can see what to change.
    expect(check.contrast.length).toBeGreaterThan(0);
  });

  it.each([
    ['ink', 'page'],
    ['ink', 'panel'],
    ['ink', 'raised'],
    ['ink', 'code-bg'],
    ['ink', 'desk'],
    ['ink-2', 'page'],
    ['ink-3', 'raised'],
    ['chrome-ink', 'chrome'],
    ['chrome-ink-2', 'chrome'],
    ['chrome-ink-3', 'chrome'],
    ['accent-ink', 'page'],
    ['accent', 'page'],
  ])('refuses a theme whose %s cannot be told from its %s', (text, surface) => {
    const theme = file();
    theme.colors[text] = theme.colors[surface];
    const check = checkThemeFile(theme);
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith(`${text} on ${surface}`))).toBe(true);
  });

  it('does not round a ratio up to its minimum', () => {
    // 4.443:1 on the page: just short of 4.5, and not shown as 4.5 either.
    const check = checkThemeFile(withColors({ ink: '#7d7d7d' }));
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('ink on page has a contrast of 4.44:1'))).toBe(true);
  });

  it('holds the colours that carry a meaning out of reach, and to a minimum on every surface', () => {
    // Surfaces in the middle, where neither set of status colours shows.
    const check = checkThemeFile(withColors({ page: '#8a8a8a', panel: '#8a8a8a', raised: '#8a8a8a', ink: '#000000', 'ink-2': '#000000', 'ink-3': '#000000', 'accent-ink': '#000000', accent: '#000000' }, 'light'));
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => /^(ok|warn|bad|info) on page/.test(error))).toBe(true);
    expect(check.errors.some((error) => error.includes('are not part of a theme'))).toBe(true);

    const findings = measureContrast('light', THEME_TEMPLATES.light.colors);
    for (const status of STATUS_ROLES) {
      for (const surface of ['page', 'panel', 'raised', 'chrome']) {
        expect(findings.some((finding) => finding.text === status && finding.on === surface)).toBe(true);
      }
    }
  });

  it('refuses an appearance that is not the true one', () => {
    const mislabelled = file('dark');
    mislabelled.appearance = 'light';
    const check = checkThemeFile(mislabelled);
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.includes('Use "dark"'))).toBe(true);
  });

  it('a header that hides the status colours refuses the theme', () => {
    const check = checkThemeFile(withColors({ chrome: '#a8650a', 'chrome-ink': '#000000', 'chrome-ink-2': '#000000', 'chrome-ink-3': '#000000' }, 'light'));
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('warn on chrome'))).toBe(true);
  });

  it('picks text for an accent button that can always be read', () => {
    expect(textOnAccent('#2563eb')).toBe('#ffffff');
    expect(textOnAccent('#6ea5ff')).toBe('#0b0d12');
    expect(textOnAccent('#ffffff')).toBe('#0b0d12');
    expect(textOnAccent('#000000')).toBe('#ffffff');
    for (let value = 0; value <= 255; value++) {
      const grey = `#${value.toString(16).padStart(2, '0').repeat(3)}`;
      expect(contrastRatio(textOnAccent(grey), grey)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('what the stylesheet and the rules agree on', () => {
  const css = stylesheetThemes();

  it('the templates are the built-in paper and dark themes', () => {
    for (const [appearance, id] of [['light', 'paper'], ['dark', 'dark']] as const) {
      for (const role of THEME_ROLES) expect(css[id][role], `${id} ${role}`).toBe(THEME_TEMPLATES[appearance].colors[role]);
    }
  });

  it('the status colours a published theme gets are those of paper and dark', () => {
    for (const [appearance, id] of [['light', 'paper'], ['dark', 'dark']] as const) {
      for (const status of STATUS_ROLES) expect(css[id][status]).toBe(STATUS_COLORS[appearance][status]);
    }
  });

  it('says which built-in themes a published theme could not copy, and why', () => {
    const dark = new Set(['dark', 'solarized-dark']);
    expect(Object.keys(css).sort()).toEqual([...BUILT_IN_THEME_IDS].sort());
    /** The texts that fall short when a built-in theme is held to the rules for a published one. */
    const short = (id: (typeof BUILT_IN_THEME_IDS)[number]): string[] => {
      const colors = Object.fromEntries(THEME_ROLES.map((role) => [role, css[id][role]]));
      // Ocean's header border is translucent, which a published theme cannot be.
      if (id === 'ocean') colors['chrome-rule'] = '#2b6690';
      const theme: ThemeFile = { name: id, appearance: dark.has(id) ? 'dark' : 'light', colors: colors as ThemeFile['colors'] };
      const findings = measureContrast(theme.appearance, theme.colors).filter((finding) => finding.verdict === 'refused');
      return [...new Set(findings.map((finding) => finding.text))].sort();
    };
    // Paper and dark are the templates: anything they could not do, nobody could.
    expect(short('paper')).toEqual([]);
    expect(short('dark')).toEqual([]);
    // Solarized keeps its faintest text fainter than a published theme may.
    expect(short('solarized-dark')).toEqual(['ink-3']);
    expect(short('solarized-light')).toEqual(['chrome-ink-3', 'ink-3']);
    // Ocean is dark blue around a white page, with rules of its own in the stylesheet for it.
    expect(short('ocean')).toEqual(expect.arrayContaining(['ink', 'a Columns label', 'accent', 'warn']));
  });
});

describe('ids, the outside choice and what the server sends', () => {
  it.each(['nightfall', 'tokyo-night', 'a', '2077', `${'a'.repeat(48)}`])('"%s" can be a theme id', (id) => {
    expect(isPublishableThemeId(id)).toBe(true);
  });

  it.each([
    ...BUILT_IN_THEME_IDS,
    'system',
    'light',
    'auto',
    'default',
    'custom',
    '',
    'Nightfall',
    '-night',
    'night fall',
    'night_fall',
    'night.fall',
    '../night',
    'night/fall',
    'a'.repeat(49),
    7,
    null,
  ])('%j cannot be a theme id', (id) => {
    expect(isPublishableThemeId(id)).toBe(false);
  });

  it('a choice names a built-in theme, the system, or a publishable id', () => {
    for (const id of ['system', 'paper', 'ocean', 'nightfall']) expect(isSelectableThemeId(id)).toBe(true);
    for (const id of ['light', '../x', '', null]) expect(isSelectableThemeId(id)).toBe(false);
    expect(parseThemeSelection({ theme: 'nightfall', generation: 'mabc-0123456789abcdef' })).toEqual({ theme: 'nightfall', generation: 'mabc-0123456789abcdef' });
    expect(parseThemeSelection({ theme: 'nightfall', generation: 'mabc', extra: 'ignored' })).toEqual({ theme: 'nightfall', generation: 'mabc' });
    for (const bad of [null, [], 'nightfall', { theme: 'nightfall' }, { theme: '../x', generation: 'g' }, { theme: 'nightfall', generation: 'G!' }, { theme: 'nightfall', generation: '' }, { theme: 'nightfall', generation: 'g'.repeat(65) }]) {
      expect(parseThemeSelection(bad)).toBeNull();
    }
  });

  it('a published theme is a checked file with a publishable id, and nothing else', () => {
    const theme: Record<string, any> = { id: 'nightfall', ...file() };
    expect(parsePublishedTheme(theme)).toEqual({ id: 'nightfall', ...THEME_TEMPLATES.dark });
    expect(parsePublishedTheme({ ...theme, id: 'paper' })).toBeNull();
    expect(parsePublishedTheme({ ...theme, id: '../x' })).toBeNull();
    expect(parsePublishedTheme({ ...theme, css: 'x' })).toBeNull();
    expect(parsePublishedTheme({ ...theme, colors: { ...theme.colors, ink: 'red' } })).toBeNull();
    expect(parsePublishedTheme(file())).toBeNull();
    expect(parsePublishedTheme(null)).toBeNull();
  });

  it('what the server sends is taken apart and only the sound parts are kept', () => {
    const good = { id: 'nightfall', ...file() };
    const snapshot = parseThemesSnapshot({
      themes: [good, { ...good, id: 'daybreak', css: 'x' }, { ...good }, 'junk', null, { ...good, id: 'second' }],
      selection: { theme: 'nightfall', generation: 'g1' },
      refused: [{ file: 'x.json', errors: ['secret'] }],
    });
    expect(snapshot.themes.map((theme) => theme.id)).toEqual(['nightfall', 'second']);
    expect(snapshot.selection).toEqual({ theme: 'nightfall', generation: 'g1' });
    expect(Object.keys(snapshot)).toEqual(['themes', 'selection']);

    expect(parseThemesSnapshot(null)).toEqual({ themes: [], selection: null });
    expect(parseThemesSnapshot({ themes: 'nightfall', selection: 'nightfall' })).toEqual({ themes: [], selection: null });

    const many = Array.from({ length: MAX_PUBLISHED_THEMES + 10 }, (_unused, index) => ({ ...good, id: `theme-${index}` }));
    expect(parseThemesSnapshot({ themes: many }).themes).toHaveLength(MAX_PUBLISHED_THEMES);
  });
});

describe('text on the surfaces the stylesheet blends', () => {
  const stylesheet = readFileSync(join(import.meta.dirname, '../../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const D = THEME_TEMPLATES.dark.colors;

  it('refuses a theme that hides the removed words of a diff', () => {
    // Found in review: accepted when text was only measured on the surfaces a theme names.
    const colors = { ...D, ink: '#ffffff', 'ink-2': '#757575', 'ink-3': '#8b7775', 'code-bg': '#757575' };
    // The removed-text wash over this code background is exactly the colour of the faint text.
    expect(paintedColors('dark', colors)['code-bg under a removed-text wash']).toBe('#8b7775');
    const check = checkThemeFile({ name: 'Hidden deletions', appearance: 'dark', colors });
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('ink-2 on code-bg has a contrast of 1.00:1'))).toBe(true);
    expect(check.errors.some((error) => error.startsWith('ink-3 is too faint on') && error.includes('code-bg under a removed-text wash: 1.00:1'))).toBe(true);
  });

  it('refuses a theme that passes on every surface it names and fails on one that is blended', () => {
    // 3.0:1 or better on every named surface, and 1.95:1 on a lit card of the Columns view under a hover wash.
    const check = checkThemeFile({ name: 'Faint on cards', appearance: 'dark', colors: { ...D, 'ink-3': '#707070' } });
    expect(check.theme).toBeNull();
    expect(check.errors).toHaveLength(1);
    expect(check.errors[0]).toMatch(/^ink-3 is too faint on 3 blended surfaces \(diff highlights, the selection, hover, Columns cards\)\./);
    expect(check.contrast.some((finding) => finding.on === 'a lit Columns card under a hover wash' && finding.text === 'ink-3' && finding.verdict === 'refused')).toBe(true);
    expect(check.contrast.filter((finding) => finding.verdict === 'refused').every((finding) => finding.blended)).toBe(true);
  });

  it('refuses a theme that fades a removed word once the reader selects it', () => {
    // Found in review: the selection was only measured over plain surfaces, not over the wash a removed word already has.
    const colors = { ...D, desk: '#390002', page: '#160034', panel: '#003a22', 'code-bg': '#5f2443', 'ink-2': '#b0d9c7', 'ink-3': '#89756d', rule: '#310861', chrome: '#000000', 'chrome-ink-3': '#54704d', 'chrome-rule': '#00182d', accent: '#d0c0b9', 'accent-ink': '#5bafff' };
    const check = checkThemeFile({ name: 'Faded when selected', appearance: 'dark', colors });
    expect(check.theme).toBeNull();
    const selectedRemoval = check.contrast.find((finding) => finding.text === 'ink-3' && finding.on === 'code-bg under a removed-text wash under the selection');
    expect(selectedRemoval?.ratio).toBeCloseTo(1.228, 2);
    expect(selectedRemoval?.verdict).toBe('refused');
  });

  it('measures the selection over every wash that can already be under the text', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const findings = measureContrast(appearance, THEME_TEMPLATES[appearance].colors);
      for (const note of ['', " (the reader's emerald accent)", " (the reader's violet accent)", " (the reader's amber accent)"]) {
        for (const surface of PAGE_SURFACES) {
          for (const wash of ['', ' under a hover wash', ' under an added-text wash', ' under a removed-text wash', ' under a diff-heading wash']) {
            for (const text of ['ink', 'ink-2', 'ink-3', ...STATUS_ROLES, `accent-ink${note}`]) {
              const on = `${surface}${wash} under the selection${note}`;
              expect(findings.some((finding) => finding.text === text && finding.on === on && finding.min === SELECTION_MINIMUM), `${text} on ${on}`).toBe(true);
            }
          }
        }
      }
    }
  });

  it('measures the selection on the header colour too, where the contents column can be selected', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const findings = measureContrast(appearance, THEME_TEMPLATES[appearance].colors);
      for (const note of ['', " (the reader's emerald accent)", " (the reader's violet accent)", " (the reader's amber accent)"]) {
        for (const surface of ['chrome', 'chrome under a pressed wash']) {
          for (const text of ['chrome-ink', 'chrome-ink-2', 'chrome-ink-3', 'ink-3', ...STATUS_ROLES]) {
            const on = `${surface} under the selection${note}`;
            expect(findings.some((finding) => finding.text === text && finding.on === on && finding.min === SELECTION_MINIMUM), `${text} on ${on}`).toBe(true);
          }
        }
      }
    }
    // A header whose faint text is the colour of the header once the reader selects it.
    const D = THEME_TEMPLATES.dark.colors;
    const chromeSelected = paintedColors('dark', D)['chrome under the selection'];
    const check = checkThemeFile({ name: 'x', appearance: 'dark', colors: { ...D, 'chrome-ink-3': chromeSelected } });
    expect(check.contrast.find((finding) => finding.text === 'chrome-ink-3' && finding.on === 'chrome under the selection')?.verdict).toBe('refused');
  });

  it('refuses a theme that hides the chapter labels of the Columns view', () => {
    const check = checkThemeFile({ name: 'Hidden labels', appearance: 'dark', colors: { ...D, ink: '#ffffff', desk: '#757575', 'ink-3': '#757575' } });
    expect(check.theme).toBeNull();
    expect(check.errors.some((error) => error.startsWith('ink-3 on desk has a contrast of 1.00:1'))).toBe(true);
    expect(check.errors.some((error) => error.startsWith('a Columns label is too faint'))).toBe(true);
  });

  it('measures every text colour of the page on every surface of the page', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const findings = measureContrast(appearance, THEME_TEMPLATES[appearance].colors);
      for (const text of ['ink', 'ink-2', 'ink-3', 'accent-ink', ...STATUS_ROLES]) {
        for (const surface of PAGE_SURFACES) {
          expect(findings.filter((finding) => finding.text === text && finding.on === surface && !finding.blended), `${text} on ${surface}`).toHaveLength(1);
          for (const wash of ['a hover wash', 'an added-text wash', 'a removed-text wash', 'a diff-heading wash', 'the selection']) {
            expect(findings.some((finding) => finding.text === text && finding.on === `${surface} under ${wash}` && finding.blended), `${text} on ${surface} under ${wash}`).toBe(true);
          }
        }
        for (const card of ['a lit Columns card', 'a near Columns card', 'a hovered Columns card', 'a far Columns card', 'the Columns trail', 'the accent wash']) {
          expect(findings.some((finding) => finding.text === text && finding.on === card)).toBe(true);
        }
      }
      for (const text of ['chrome-ink', 'chrome-ink-2', 'chrome-ink-3', 'ink-3', 'accent', ...STATUS_ROLES]) {
        expect(findings.some((finding) => finding.text === text && finding.on === 'chrome')).toBe(true);
      }
    }
  });

  it('lets nothing fall below 2:1 anywhere but under the reader\'s own selection', () => {
    for (const tier of Object.values(CONTRAST_MINIMUMS)) {
      expect(tier.plain).toBeGreaterThanOrEqual(2.5);
      expect(tier.blended).toBeGreaterThanOrEqual(2);
    }
    expect(SELECTION_MINIMUM).toBeGreaterThanOrEqual(1.4);
    for (const appearance of ['light', 'dark'] as const) {
      for (const finding of measureContrast(appearance, THEME_TEMPLATES[appearance].colors)) {
        expect(finding.min, `${finding.text} on ${finding.on}`).toBeGreaterThanOrEqual(finding.on.includes('under the selection') ? SELECTION_MINIMUM : 2);
      }
    }
  });

  it('refuses a theme whose text is the colour of any surface it can be drawn on', () => {
    // The attack in general: take a sound theme, work out a surface it paints, and give a text colour that surface's colour.
    for (const appearance of ['light', 'dark'] as const) {
      const sound = THEME_TEMPLATES[appearance].colors;
      const painted = paintedColors(appearance, sound);
      const pageSurfaces = Object.keys(painted).filter((name) => /^(page|panel|raised|code-bg|desk)( under|$)|Columns card|Columns trail|accent wash$/.test(name));
      for (const surface of pageSurfaces) {
        for (const text of ['ink', 'ink-2', 'ink-3', 'accent-ink'] as const) {
          const check = checkThemeFile({ name: 'x', appearance, colors: { ...sound, [text]: painted[surface] } });
          expect(check.theme, `${appearance}: ${text} the colour of ${surface}`).toBeNull();
        }
      }
      for (const surface of ['chrome', 'chrome under a pressed wash']) {
        for (const text of ['chrome-ink', 'chrome-ink-2', 'chrome-ink-3', 'ink-3'] as const) {
          expect(checkThemeFile({ name: 'x', appearance, colors: { ...sound, [text]: painted[surface] } }).theme, `${appearance}: ${text} the colour of ${surface}`).toBeNull();
        }
      }
    }
  });

  it('accepts well-known palettes once their faintest text is strong enough', () => {
    const tokyo = { desk: '#16161e', page: '#1a1b26', panel: '#16161e', raised: '#24283b', 'code-bg': '#1f2335', ink: '#c0caf5', 'ink-2': '#a9b1d6', 'ink-3': '#565f89', rule: '#292e42', 'rule-strong': '#3b4261', chrome: '#16161e', 'chrome-ink': '#c0caf5', 'chrome-ink-2': '#a9b1d6', 'chrome-ink-3': '#565f89', 'chrome-rule': '#101014', accent: '#7aa2f7', 'accent-ink': '#7dcfff' };
    // As the palette ships, its comment colour is too faint for labels: 2.35:1 on a card.
    const asShipped = checkThemeFile({ name: 'Tokyo Night', appearance: 'dark', colors: tokyo });
    expect(asShipped.theme).toBeNull();
    expect(asShipped.errors.every((error) => error.startsWith('ink-3') || error.startsWith('chrome-ink-3'))).toBe(true);
    expect(checkThemeFile({ name: 'Tokyo Night', appearance: 'dark', colors: { ...tokyo, 'ink-3': '#7982a9', 'chrome-ink-3': '#7982a9' } }).errors).toEqual([]);
  });

  it('the theme the specification shows is one that is accepted', () => {
    const spec = readFileSync(join(import.meta.dirname, '../../../spec/05-server.md'), 'utf8');
    const example = /```json\n(\{\n  "name": "Nightfall"[\s\S]*?\n\})\n```/.exec(spec);
    expect(example).not.toBeNull();
    expect(checkThemeFile(JSON.parse(example![1])).errors).toEqual([]);
  });

  // The rules above are only as good as their picture of the stylesheet. These hold the two together.
  const blends = (() => {
    const found: Array<{ property: string; first: string; share: number; second: string }> = [];
    for (const declaration of stylesheet.matchAll(/([a-z-]+)\s*:\s*([^;{}]*color-mix\([^;{}]*)/g)) {
      for (const mixed of declaration[2].matchAll(/color-mix\(in oklab, (var\(--[a-z0-9-]+\)|currentColor|#[0-9a-fA-F]+) (\d+)%, (var\(--[a-z0-9-]+\)|transparent)\)/g)) {
        found.push({ property: declaration[1], first: mixed[1], share: Number(mixed[2]) / 100, second: mixed[3] });
      }
    }
    return found;
  })();
  const isSurface = (property: string) => property === 'background' || property === 'background-color' || property.startsWith('--');

  it('finds the blends of the stylesheet at all', () => {
    expect(blends.length).toBeGreaterThan(30);
    expect(stylesheet.match(/color-mix\(/g)).toHaveLength(blends.length);
    expect(blends.every((blend) => blend.share > 0 && blend.share < 1)).toBe(true);
  });

  it('knows every wash the stylesheet lays under text, at its strongest', () => {
    /** Washes that are not surfaces for text, and why. */
    const notUnderText: Record<string, string> = {
      '#000 32%': 'the scrim behind a dialog: the dialog is drawn over it',
      'var(--accent) 42%': 'a three-pixel rule in the margin of a section',
      'var(--gc-on-cv) 12%': 'a Columns label hovered: a wash of its own colour',
      'var(--raised) 90%': 'the Columns trail, worked out as a surface of its own',
    };
    const strongest: Record<string, number> = {};
    for (const blend of blends.filter((item) => item.second === 'transparent' && isSurface(item.property))) {
      const key = `${blend.first} ${Math.round(blend.share * 100)}%`;
      if (key in notUnderText) continue;
      // A wash of the text's own colour is the hover wash under another name.
      const colour = blend.first === 'currentColor' ? 'ink' : /^var\(--([a-z-]+)\)$/.exec(blend.first)?.[1];
      expect(colour !== undefined && colour in PAINTED_WASHES, `a wash of ${blend.first} is not accounted for in src/core/theme.ts`).toBe(true);
      strongest[colour!] = Math.max(strongest[colour!] ?? 0, blend.share);
    }
    // Not weaker than the stylesheet, and not stronger either: the figure in the rules is the real one.
    expect(strongest).toEqual({ ...PAINTED_WASHES });
    expect(blends.some((blend) => blend.first === 'var(--raised)' && blend.second === 'transparent' && blend.share === PAINTED_BLENDS.trail)).toBe(true);
  });

  it('knows every surface and text the stylesheet blends from two colours', () => {
    const known: Record<string, number> = {
      'var(--accent) var(--page)': PAINTED_BLENDS.accentWash,
      'var(--accent) var(--ink)': PAINTED_BLENDS.accentHover,
      'var(--desk) var(--ink)': PAINTED_BLENDS.canvas,
      'var(--raised) var(--ink)': PAINTED_BLENDS.litCard,
      'var(--ink) var(--cv)': PAINTED_BLENDS.canvasLabel,
    };
    /** Blends with more than one strength: each strength is a surface of its own. */
    const several: Record<string, number[]> = {
      // The second of each pair belongs to the built-in ocean theme alone, which a published theme never wears.
      'var(--gc-lit) var(--cv)': [PAINTED_BLENDS.nearCard, PAINTED_BLENDS.farCard, PAINTED_BLENDS.hoveredCard, 0.3],
      'var(--ink) var(--gc-dim)': [PAINTED_BLENDS.farCardText, 0.86],
    };
    const seen = new Set<string>();
    for (const blend of blends.filter((item) => item.second !== 'transparent' && isSurface(item.property))) {
      const key = `${blend.first} ${blend.second}`;
      seen.add(key);
      if (key in several) expect(several[key], `${key} at ${blend.share}`).toContain(blend.share);
      else expect(known[key], `a blend of ${key} is not accounted for in src/core/theme.ts`).toBe(blend.share);
    }
    expect([...seen].sort()).toEqual([...Object.keys(known), ...Object.keys(several)].sort());
  });

  it('finds no component blending a role colour for itself', () => {
    const roles = 'desk|page|panel|raised|ink|ink-2|ink-3|rule|rule-strong|accent|accent-ink|accent-wash|chrome|chrome-ink|chrome-ink-2|chrome-ink-3|chrome-rule|code|ok|warn|bad|info|viz';
    const modifier = new RegExp(`\\b(?:text|bg|border|ring|outline|decoration|fill|stroke|from|via|to)-(?:${roles})/\\d`);
    const components = import.meta.glob('../../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const sources = Object.entries(components).filter(([path]) => !path.includes('/test/'));
    expect(sources.length).toBeGreaterThan(15);
    for (const [path, source] of sources) expect(modifier.test(source), `${path} blends a role colour with an opacity modifier`).toBe(false);
  });
});

describe('the accents a reader can choose', () => {
  it('are the ones the stylesheet sets', () => {
    const css = readFileSync(join(import.meta.dirname, '../../index.css'), 'utf8');
    for (const appearance of ['light', 'dark'] as const) {
      for (const [name, pair] of Object.entries(READER_ACCENTS[appearance])) {
        const rule = `${appearance === 'dark' ? '.dark' : ''}[data-accent='${name}'] { --accent: ${pair.accent}; --accent-ink: ${pair.ink}; }`;
        expect(css, rule).toContain(`\n${rule}`);
      }
    }
    expect(css.match(/\[data-accent='[a-z]+'\] \{/g)).toHaveLength(6);
  });

  it('are held to the same minimums as the accent a theme comes with', () => {
    // Sound with its own accent, but its page is a green that the reader's emerald links vanish into.
    const colors = { ...THEME_TEMPLATES.light.colors };
    const findings = measureContrast('light', colors);
    for (const name of ['emerald', 'violet', 'amber']) {
      for (const surface of PAGE_SURFACES) {
        expect(findings.some((finding) => finding.text === `accent-ink (the reader's ${name} accent)` && finding.on === surface && finding.min === CONTRAST_MINIMUMS.link.plain)).toBe(true);
        expect(findings.some((finding) => finding.text === `accent (the reader's ${name} accent)` && finding.on === surface)).toBe(true);
      }
    }
    // Sound with the accent it comes with; its header is too dark for the reader's emerald or amber to show on.
    const check = checkThemeFile({ name: 'x', appearance: 'light', colors: { ...colors, chrome: '#d0d0d0', 'chrome-ink-3': '#4a4a4a', 'ink-3': '#5a5a5a' } });
    expect(check.theme).toBeNull();
    expect(check.errors).toEqual([
      "accent (the reader's emerald accent) on chrome has a contrast of 2.82:1 and needs at least 3:1.",
      "accent (the reader's amber accent) on chrome has a contrast of 2.79:1 and needs at least 3:1.",
    ]);
  });
});

describe('text that is printed', () => {
  it('loses every control and invisible character but the line break', () => {
    const escape = String.fromCodePoint(0x1b);
    expect(plainText(`a${escape}[2J${escape}[Hb\nc\td${String.fromCodePoint(0x202e)}e${String.fromCodePoint(0x7)}`)).toBe('a?[2J?[Hb\nc?d?e?');
    expect(plainText('plain text, with punctuation: é 策盤')).toBe('plain text, with punctuation: é 策盤');
  });
});
