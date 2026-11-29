import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, test } from 'bun:test';

import { fadedClasses, fadedSelectors } from '../styles/guards';
import { read, withoutComments } from '../styles/looks';

const styles = join(import.meta.dirname, '../../styles');
const source = join(import.meta.dirname, '../..');

const styleFiles = ['kit', 'features']
  .filter((dir) => existsSync(join(styles, dir)))
  .flatMap((dir) =>
    readdirSync(join(styles, dir))
      .filter((name) => name.endsWith('.css'))
      .map((name) => `${dir}/${name}`)
  );

const walk = (dir: string): string[] =>
  readdirSync(join(source, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(`${dir}/${entry.name}`) : entry.name.endsWith('.tsx') ? [`${dir}/${entry.name}`] : []
  );

const markupFiles = ['features', 'ui'].flatMap(walk);

const DIMMED_ON_PURPOSE = ['.sec.is-dim', '.sec.is-dim:hover'];

const fadingForms = [
  'opacity-70',
  'opacity-75',
  'hover:opacity-80',
  'md:opacity-50',
  'opacity-[.5]',
  'opacity-[35%]',
  'opacity-(--veil)',
  'text-ink-3/70',
  'text-[var(--ink)]/50',
  'text-(--ink)/50',
  'text-bad/[0.5]',
  'group-hover:text-ink/60',
];

const plainForms = ['opacity-0', 'opacity-100', 'hover:opacity-100', 'text-sm/6', 'text-[11.5px]/5', 'w-1/2', 'text-ink-3'];

describe('status figures in a chosen row, and no text faded by opacity (972b704)', () => {
  test('no stylesheet fades anything but a control that cannot be used', () => {
    fc.assert(
      fc.property(fc.constantFrom(...styleFiles), (file) => {
        const faded = fadedSelectors(withoutComments(read(file))).filter((selector) => !DIMMED_ON_PURPOSE.includes(selector));
        expect(faded, `${file} fades text`).toEqual([]);
      }),
      { numRuns: styleFiles.length * 20 }
    );
  });

  test('no component weakens text with an opacity or an alpha class', () => {
    fc.assert(
      fc.property(fc.constantFrom(...markupFiles), (file) => {
        expect(fadedClasses(readFileSync(join(source, file), 'utf8')), `${file} fades text`).toEqual([]);
      }),
      { numRuns: markupFiles.length * 20 }
    );
  });

  test('a class that fades text is caught in every way it can be written', () => {
    fc.assert(
      fc.property(fc.constantFrom(...fadingForms), (name) => {
        expect(fadedClasses(name), name).not.toEqual([]);
      }),
      { numRuns: fadingForms.length * 2 }
    );
  });

  test('a class that does not weaken text is let through', () => {
    fc.assert(
      fc.property(fc.constantFrom(...plainForms), (name) => {
        expect(fadedClasses(name), name).toEqual([]);
      }),
      { numRuns: plainForms.length * 2 }
    );
  });
});
