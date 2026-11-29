// @vitest-environment node
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashText } from '../../../src/core/hash.ts';
import type { SpecFileData } from '../../../src/core/types.ts';
import { HttpError } from '../../context.ts';
import { serial } from '../../serial.ts';
import { specChange, writeSpecFile } from '../../workspace.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

let ws: TestWorkspace;
let round = 0;

beforeAll(() => {
  ws = makeWorkspace();
});

afterAll(() => ws.cleanup());

describe('change the specification folder one request at a time (f63deef)', () => {
  it('runs tasks under one key one at a time, in the order they were queued, whatever their delays', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.nat({ max: 6 }), { minLength: 2, maxLength: 6 }), async (delays) => {
        const key = `property-key-${round++}`;
        const log: number[] = [];
        const tasks = delays.map((ms, at) =>
          serial(key, async () => {
            log.push(at * 2);
            await new Promise((resolve) => setTimeout(resolve, ms));
            log.push(at * 2 + 1);
            return at;
          })
        );
        const results = await Promise.all(tasks);
        expect(results).toEqual(delays.map((_, at) => at));
        expect(log).toEqual(delays.flatMap((_, at) => [at * 2, at * 2 + 1]));
      }),
      { numRuns: 20 }
    );
  });

  it('lets exactly one of many racing writes based on the same text through, and keeps that one’s text', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 8 }), fc.array(fc.stringMatching(/^[A-Za-z0-9 ]{1,12}$/), { minLength: 2, maxLength: 8 }), async (wanted, words) => {
        const path = `races/round-${round++}.md`;
        const contents = words.slice(0, wanted).map((word, at) => `# Attempt ${at}: ${word}\n`);
        const base = '# Base\n';
        await writeSpecFile(ws.ctx, path, base, null);
        const baseHash = hashText(base);

        const results = await Promise.allSettled(contents.map((content) => specChange(ws.ctx, () => writeSpecFile(ws.ctx, path, content, baseHash))));
        const written = results.filter((result): result is PromiseFulfilledResult<SpecFileData> => result.status === 'fulfilled');
        const refused = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
        expect(written).toHaveLength(1);
        expect(refused).toHaveLength(contents.length - 1);
        for (const refusal of refused) expect((refusal.reason as HttpError).status).toBe(409);
        expect(ws.read(`spec/${path}`)).toBe(written[0].value.content);
        expect(contents).toContain(written[0].value.content);
      }),
      { numRuns: 25 }
    );
  });

  it('gives every concurrent write in one folder its own temporary file, so each chapter holds its own text', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9_-]{1,10}$/), { minLength: 2, maxLength: 16 }), async (words) => {
        const folder = `many/round-${round++}`;
        const contents = words.map((word, at) => `# Chapter ${at} ${word}\n`);
        await Promise.all(contents.map((content, at) => writeSpecFile(ws.ctx, `${folder}/${at}.md`, content, null)));
        for (const [at, content] of contents.entries()) expect(ws.read(`spec/${folder}/${at}.md`)).toBe(content);
        expect(readdirSync(join(ws.ctx.specPath, folder)).filter((entry) => entry.endsWith('.sakuban-tmp'))).toEqual([]);
      }),
      { numRuns: 15 }
    );
  });
});
