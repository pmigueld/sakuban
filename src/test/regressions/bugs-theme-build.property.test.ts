import fc from 'fast-check';
import { describe, expect, test } from 'bun:test';

import viteConfig from '../../../vite.config';

type BuildOptions = { assetsInlineLimit?: number | ((filePath: string) => boolean) };

const resolved = (viteConfig as (env: { command: string; mode: string }) => { build?: BuildOptions })({ command: 'build', mode: 'production' });

const VITE_DEFAULT_INLINE_LIMIT = 4096;

const inlineLimit = (): number => {
  const limit = resolved.build?.assetsInlineLimit;
  return typeof limit === 'number' ? limit : VITE_DEFAULT_INLINE_LIMIT;
};

describe("write every font as a file, so the page's policy loads it (aa462f3)", () => {
  test('no asset of any size is written into the stylesheet as a data address', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 512 * 1024 }), (bytes) => {
        expect(bytes < inlineLimit(), `${bytes} bytes would become a data: address the page refuses`).toBe(false);
      }),
      { numRuns: 200 }
    );
  });

  test('the build keeps the limit a number Vite reads as a threshold', () => {
    expect(typeof resolved.build?.assetsInlineLimit).toBe('number');
  });
});
