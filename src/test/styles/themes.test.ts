import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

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

/** The accent is the reader's choice, set once for every theme. */
const ACCENT = new Set(['--accent', '--accent-ink']);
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
