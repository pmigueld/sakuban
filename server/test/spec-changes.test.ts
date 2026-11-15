// @vitest-environment node
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '../../src/core/hash.ts';
import type { SpecFileData } from '../../src/core/types.ts';
import type { HttpError } from '../context.ts';
import { specChange, writeSpecFile } from '../workspace.ts';
import { INTRO, makeWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

describe('changes in turn', () => {
  it('lets exactly one write based on the same text through when they race', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const base = hashText(INTRO);
    const saved = Array.from({ length: 10 }, (_, i) =>
      specChange(ws.ctx, () => writeSpecFile(ws.ctx, '01-intro.md', `${INTRO}Racing write ${i}.\n`, base))
    );

    const results = await Promise.allSettled(saved);
    const written = results.filter((r): r is PromiseFulfilledResult<SpecFileData> => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(written).toHaveLength(1);
    expect(refused).toHaveLength(9);
    for (const refusedWrite of refused) expect((refusedWrite.reason as HttpError).status).toBe(409);
    // The file holds the text of the one write that got through, not of a later one.
    expect(ws.read('spec/01-intro.md')).toBe(written[0].value.content);
    expect(ws.read('spec/01-intro.md')).toMatch(/^Racing write \d+\.$/m);
  });

  it('writes many new chapters at once, each with its own text and no temporary file left behind', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const saved = Array.from({ length: 20 }, (_, i) =>
      specChange(ws.ctx, () => writeSpecFile(ws.ctx, `part/chapter-${i}.md`, `# Chapter ${i}\n`, null))
    );
    await Promise.all(saved);

    const expected = Array.from({ length: 20 }, (_, i) => `chapter-${i}.md`).sort();
    for (let i = 0; i < 20; i++) expect(ws.read(`spec/part/chapter-${i}.md`)).toBe(`# Chapter ${i}\n`);
    // Every write's temporary file was renamed away: none of them is still sitting in the folder.
    expect(readdirSync(join(ws.root, 'spec/part')).sort()).toEqual(expected);
  });
});
