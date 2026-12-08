import fc from 'fast-check';
import { describe, expect, test } from 'bun:test';

import { rulesOf } from '../styles/guards';
import { ACCENT_IDS, LOOKS, PAIRINGS, measure, read, withoutComments } from '../styles/looks';

const statusInks = ['--ok', '--warn', '--bad'];
const sheets = ['--page', '--panel', '--raised'];
const edges = ['--well-border', '--control-border'];
const edgeSurfaces = ['--page', '--panel', '--raised', '--chrome'];

const v = (name: string) => `var(${name})`;

const deletedWord = rulesOf(withoutComments(read('features/runs.css'))).find((rule) => rule.selector === '.wdiff del');

describe('keep text readable on every fill, not only on a sheet (d4b7328)', () => {
  test('a deleted word on its own tint reaches 4.5:1 in every look', () => {
    expect(deletedWord, '.wdiff del states its ink and its tint').toBeDefined();
    const ink = /(?:^|;)\s*color\s*:\s*([^;]+);/.exec(deletedWord!.body)![1].trim();
    const tint = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+);/.exec(deletedWord!.body)![1].trim();
    fc.assert(
      fc.property(fc.constantFrom(...LOOKS), (look) => {
        const found = measure({ where: 'a deleted word', ink, on: [v('--code-bg'), tint], min: 4.5 }, look);
        expect(found, `${look.look}: the deleted word cannot be measured`).not.toBeNull();
        expect(found!, `${look.look}: a deleted word in ${ink}`).toBeGreaterThanOrEqual(4.5);
      }),
      { numRuns: LOOKS.length * 8 }
    );
  });

  test('every pairing of text or an edge on a fill reaches its floor in every look', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LOOKS), (look) => {
        for (const pairing of PAIRINGS) {
          const found = measure(pairing, look);
          expect(found, `${look.look}: ${pairing.where} cannot be measured`).not.toBeNull();
          expect(found!, `${look.look}: ${pairing.where}, ${pairing.ink}`).toBeGreaterThanOrEqual(pairing.min);
        }
      }),
      { numRuns: LOOKS.length * 8 }
    );
  });
});

describe('status figures in a chosen row, and no text faded by opacity (972b704)', () => {
  test('a status figure in a chosen row reaches 4.5:1 on every sheet and in every look', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LOOKS), (look) => {
        for (const ink of statusInks) {
          for (const sheet of sheets) {
            const found = measure({ where: 'a status figure in a chosen row', ink: v(ink), on: [v(sheet), v('--quiet-active')], min: 4.5 }, look);
            expect(found, `${look.look}: ${ink} on ${sheet} in a chosen row cannot be measured`).not.toBeNull();
            expect(found!, `${look.look}: ${ink} on ${sheet} in a chosen row`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }),
      { numRuns: LOOKS.length * 8 }
    );
  });
});

describe('keep a label on the accent at 4.5:1 (460421a)', () => {
  test('every accent carries its label at 4.5:1 in every look', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LOOKS), (look) => {
        for (const id of ACCENT_IDS) {
          const found = measure({ where: `the label on a ${id} button`, ink: v('--on-accent'), on: [v(`--accent-${id}`)], min: 4.5 }, look);
          expect(found, `${look.look}: the label on ${id} cannot be measured`).not.toBeNull();
          expect(found!, `${look.look}: the label on ${id}`).toBeGreaterThanOrEqual(4.5);
        }
      }),
      { numRuns: LOOKS.length * 8 }
    );
  });

});

describe('close six findings from review of the rebuilt interface (a1e6c45)', () => {
  test('the edge of a control reaches 3:1 on every surface in every look', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LOOKS), (look) => {
        for (const edge of edges) {
          for (const surface of edgeSurfaces) {
            const found = measure({ where: 'the edge of a control', ink: v(edge), on: [v(surface)], min: 3 }, look);
            expect(found, `${look.look}: ${edge} on ${surface} cannot be measured`).not.toBeNull();
            expect(found!, `${look.look}: ${edge} on ${surface}`).toBeGreaterThanOrEqual(3);
          }
        }
      }),
      { numRuns: LOOKS.length * 8 }
    );
  });
});
