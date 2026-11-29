// @vitest-environment node
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { gitOk } from '../../git.ts';
import { diffFiles, parseDiffBundle } from '../../runs/engine.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M'];
const FILES = ['one.txt', 'two.txt', 'three.txt'];

let cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

interface Change {
  kind: 'add' | 'modify' | 'delete' | 'rename' | 'binary';
  slot: number;
  name: string;
  text: string;
}

const change = fc.record({
  kind: fc.constantFrom<Change['kind']>('add', 'modify', 'delete', 'rename', 'binary'),
  slot: fc.integer({ min: 0, max: 2 }),
  name: fc.stringMatching(/^[a-z][a-z0-9 _-]{0,12}\.txt$/),
  text: fc.string({ minLength: 0, maxLength: 40 }).filter((text) => !text.includes('\0')),
});

function readOrEmpty(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function apply(ws: TestWorkspace, step: Change, counter: number): void {
  const path = join(ws.root, FILES[step.slot]);
  if (step.kind === 'modify') writeFileSync(path, `${readOrEmpty(path)}${step.text}\n`);
  if (step.kind === 'add') writeFileSync(join(ws.root, `${counter}-${step.name}`), `${step.text}\n`);
  if (step.kind === 'binary') writeFileSync(path, Buffer.from([0, 1, 2, counter % 256]));
  if (step.kind === 'delete') rmSync(path, { force: true });
  if (step.kind === 'rename') {
    try {
      renameSync(path, join(ws.root, `${counter}-${step.name}`));
    } catch {}
  }
}

function workspace(): TestWorkspace {
  const files: Record<string, string> = {};
  for (const name of FILES) files[name] = `${name}\n`;
  const ws = makeWorkspace({ files });
  cleanups.push(ws.cleanup);
  return ws;
}

describe('one diff call against three', () => {
  it('names the same files and patch as the separate calls after any sequence of changes', async () => {
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 4 }), async (changes) => {
        const ws = workspace();
        for (const step of changes) {
          counter += 1;
          apply(ws, step, counter);
        }
        ws.git('add', '-A');
        const base = ws.git('rev-parse', 'HEAD');
        const combined = await gitOk(ws.root, [
          'diff',
          ...DIFF_FLAGS,
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--raw',
          '-z',
          '--numstat',
          '-z',
          '--patch',
          base,
          '--',
        ]);
        const patch = await gitOk(ws.root, ['diff', ...DIFF_FLAGS, '--src-prefix=a/', '--dst-prefix=b/', base, '--']);
        const expected = await diffFiles(ws.root, base, null, []);
        const parsed = parseDiffBundle(combined);
        expect(parsed.files).toEqual(expected);
        expect(parsed.diff).toBe(patch);
      }),
      { numRuns: 5 }
    );
  }, 30_000);
});
