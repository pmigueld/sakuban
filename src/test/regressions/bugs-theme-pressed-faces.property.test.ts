import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, test } from 'bun:test';

import { variantsWithoutPressedFace } from '../styles/guards';
import { read, withoutComments } from '../styles/looks';

const styles = join(import.meta.dirname, '../../styles');

const styleFiles = ['kit', 'features']
  .filter((dir) => existsSync(join(styles, dir)))
  .flatMap((dir) =>
    readdirSync(join(styles, dir))
      .filter((name) => name.endsWith('.css'))
      .map((name) => `${dir}/${name}`)
  );

const pressedSuffix: Record<string, string> = {
  active: ':active:not(:disabled)',
  'hover-active': ':is(:hover, :active):not([data-disabled], :disabled)',
  'active-not-disabled': ':active:not([data-disabled], :disabled)',
  hover: ':hover',
  'not-active': ':not(:active)',
};

const keepsItsFace = new Set(['active', 'hover-active', 'active-not-disabled']);

const arbitraryVariant = fc.record({
  resting: fc.boolean(),
  pressed: fc.constantFrom('none', ...Object.keys(pressedSuffix)),
});

const arbitrarySheet = fc.array(arbitraryVariant, { maxLength: 6 });

function sheetOf(variants: Array<{ resting: boolean; pressed: string }>): { css: string; missing: string[] } {
  const rules = [`[data-slot='button']:active:not(:disabled) { background: grey; }`];
  const missing: string[] = [];
  variants.forEach((variant, index) => {
    if (!variant.resting) return;
    const name = `v${index}`;
    rules.push(`[data-slot='button'][data-variant='${name}'] { background: blue; }`);
    if (variant.pressed !== 'none') rules.push(`[data-slot='button'][data-variant='${name}']${pressedSuffix[variant.pressed]} { background: navy; }`);
    if (!keepsItsFace.has(variant.pressed)) missing.push(`button ${name}`);
  });
  return { css: rules.join(' '), missing };
}

describe('a pressed button keeps its own face, also from the keyboard (cad8c1c)', () => {
  test('every filled variant of every stylesheet says what it looks like pressed', () => {
    fc.assert(
      fc.property(fc.constantFrom(...styleFiles), (file) => {
        expect(variantsWithoutPressedFace(withoutComments(read(file))), `${file} hands a variant the plain pressed face`).toEqual([]);
      }),
      { numRuns: styleFiles.length * 20 }
    );
  });

  test('a generated variant is reported exactly when it does not say what it looks like pressed', () => {
    fc.assert(
      fc.property(arbitrarySheet, (variants) => {
        const { css, missing } = sheetOf(variants);
        expect(variantsWithoutPressedFace(css)).toEqual(missing);
      }),
      { numRuns: 60 }
    );
  });
});
