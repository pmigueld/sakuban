import { describe, expect, it } from 'vitest';
import { read, withoutComments } from './looks';

const files = ['base', 'features/document', 'features/margin', 'features/runs', 'kit/actions', 'kit/forms', 'kit/structure'];
const css = (file: string) => withoutComments(read(`${file}.css`));

describe('component corners and keyboard focus', () => {
  it.each(files)('%s uses the theme’s corner sizes', (file) => {
    const radii = css(file).match(/border(?:-[\w-]+)?-radius:\s*[^;}]+/g) ?? [];
    for (const radius of radii) {
      expect(radius.replace(/calc\([^;]+\)/g, ''), radius).not.toMatch(/\d+(px|%)/);
    }
  });

  it('leaves each control’s corner shape alone on focus', () => {
    expect(css('base').match(/:focus-visible\s*\{[^}]+\}/)?.[0]).not.toContain('radius');
  });

  it.each([
    ['kit/forms', "[data-slot='textarea']:focus-visible", '0'],
    ['kit/structure', "[data-slot='tabs-tab']:focus-visible", '-2px'],
    ['features/margin', '.history-version-toggle:focus-visible', '-2px'],
    ['features/document', '.editor:focus-visible', '0'],
  ])('%s gives %s a solid focus ring with offset %s', (file, selector, offset) => {
    const rule = css(file).split(`${selector} {`)[1]?.split('}')[0];
    expect(rule).toContain('outline: 2px solid var(--focus);');
    expect(rule).toContain(`outline-offset: ${offset};`);
  });

  it('reserves the outline for focus on selected run rows and invalid switches', () => {
    expect(css('features/runs').split(".run-row[data-ticked='true'] {")[1].split('}')[0]).not.toContain('outline:');
    expect(css('kit/forms').split("[data-slot='switch'][data-invalid] {")[1].split('}')[0]).not.toContain('outline:');
  });
});
