// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_THEME_IDS,
  MAX_PUBLISHED_THEMES,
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
  parsePublishedTheme,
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
    // 2.45:1 on the page: above the minimum of 2 for the faintest text, below 3.
    const check = checkThemeFile(withColors({ 'ink-3': '#5b5b5b' }));
    expect(check.theme).not.toBeNull();
    expect(check.warnings.some((warning) => warning.startsWith('ink-3 on page'))).toBe(true);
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

  it('every built-in theme meets the minimums asked of a published one, but for ocean and its blue desk', () => {
    const dark = new Set(['dark', 'solarized-dark']);
    expect(Object.keys(css).sort()).toEqual([...BUILT_IN_THEME_IDS].sort());
    for (const id of BUILT_IN_THEME_IDS) {
      const colors = Object.fromEntries(THEME_ROLES.map((role) => [role, css[id][role]]));
      // Ocean's header border is translucent, which a published theme cannot be.
      if (id === 'ocean') colors['chrome-rule'] = '#2b6690';
      const theme: ThemeFile = { name: id, appearance: dark.has(id) ? 'dark' : 'light', colors: colors as ThemeFile['colors'] };
      const refused = checkThemeFile(JSON.parse(serializeThemeFile(theme))).errors;
      if (id === 'ocean') {
        // Dark blue around a white page: the one built-in theme a published theme could not copy.
        expect(refused.some((error) => error.startsWith('ink on desk'))).toBe(true);
        expect(refused.filter((error) => / on (page|panel|raised|code-bg) /.test(error))).toEqual([]);
      } else if (dark.has(id) || id === 'paper') {
        expect(refused, id).toEqual([]);
      } else {
        // Solarized light keeps its own status colours, so only its theme colours are held to the rules.
        expect(refused.filter((error) => !/^(ok|warn|bad|info) on /.test(error) && !error.includes('are not part of a theme')), id).toEqual([]);
      }
    }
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
