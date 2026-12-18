import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import { sectionHistory } from '../../history.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('harden the run engine after review (834f4f6)', () => {
  it('gives a chapter with a non-ASCII file name all its versions, not an empty history', async () => {
    const ascii = [...'abcxyzABC019'];
    const wide = [...'éñüøçßÅΩαβγдежий中文字書가나다𠀀𠀋𪚥'];
    const chapterName = fc
      .tuple(fc.constantFrom(...ascii, ...wide), fc.array(fc.constantFrom(...ascii, ...wide, '_', '-'), { maxLength: 14 }), fc.constantFrom(...wide))
      .map(([first, rest, required]) => [first, ...rest, required].join(''));
    await fc.assert(
      fc.asyncProperty(chapterName, async (name) => {
        const ws: TestWorkspace = makeWorkspace({
          files: {
            'spec/01-intro.md': INTRO,
            [`spec/02-${name}.md`]: `# Section <!-- section:id="section" -->\n\nFirst word.\n`,
          },
        });
        cleanups.push(ws.cleanup);
        ws.write(`spec/02-${name}.md`, `# Section <!-- section:id="section" -->\n\nSecond word.\n`);
        ws.git('add', '-A');
        ws.git('-c', 'user.name=A', '-c', 'user.email=a@example.com', 'commit', '-q', '-m', 'a second version');
        const versions = await sectionHistory(ws.ctx, `02-${name}#section`);
        expect(versions.length).toBeGreaterThanOrEqual(2);
        expect(versions.map((version) => version.source)).toContain('# Section\n\nFirst word.');
        expect(versions.map((version) => version.source)).toContain('# Section\n\nSecond word.');
      }),
      { numRuns: 4 }
    );
  }, 20_000);
});
