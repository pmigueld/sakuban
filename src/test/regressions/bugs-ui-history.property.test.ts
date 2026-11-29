import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpecFileData, WriteFileRequest } from '../../core';
import { hashText } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), workspace: vi.fn(), runs: vi.fn(), agents: vi.fn() } };
});

import { api } from '../../api/client';
import { redo, setStatus, undo } from '../../store/actions';
import { historySize } from '../../store/history';
import { getState, resetState, setFiles } from '../../store/store';

vi.setConfig({ testTimeout: 30_000 });

const { ApiError } = await vi.importActual<typeof import('../../api/client')>('../../api/client');

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const THREE = [
  '# One <!-- section:id="one" -->',
  '',
  'First.',
  '',
  '## Two <!-- section:id="two" -->',
  '',
  'Second.',
  '',
  '# Three <!-- section:id="three" -->',
  '',
  'Third.',
].join('\n');

const REF = '01-one#one';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const content = () => getState().spec.chapterByKey.get('01-one')?.content;
const statusArb = fc.constantFrom('draft', 'ready', 'in-progress', 'done', 'blocked') as fc.Arbitrary<'draft' | 'ready' | 'in-progress' | 'done' | 'blocked'>;

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', THREE)]);
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
});

describe('three findings from review of dragging, undo and panning (1a214ec)', () => {
  it('undoes the earlier edit before making one asked for while the undo is still writing', async () => {
    await fc.assert(
      fc.asyncProperty(statusArb, statusArb, async (first, second) => {
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([file('01-one.md', THREE)]);
        let release!: () => void;
        vi.mocked(api.writeFile).mockReset();
        vi.mocked(api.writeFile).mockImplementationOnce(
          (body: WriteFileRequest) =>
            new Promise((resolve) => {
              release = () => resolve({ file: file(body.path, body.content) });
            })
        );
        vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

        const firstEdit = setStatus(REF, first);
        await settle();
        const undoing = undo();
        const secondEdit = setStatus(REF, second);
        await settle();
        release();
        await firstEdit;

        expect(await undoing).toBe(true);
        await secondEdit;
        expect(getState().spec.sectionByRef.get(REF)?.status).toBe(second);
        expect(getState().notices).toEqual([]);
        expect(await undo()).toBe(true);
        expect(content()).toBe(THREE);
      }),
      { numRuns: 8 }
    );
  });

  it('keeps the entry of an undo or redo whose write failed, so it can be tried again', async () => {
    await fc.assert(
      fc.asyncProperty(statusArb, fc.constantFrom('undo', 'redo'), async (status, step) => {
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([file('01-one.md', THREE)]);
        vi.mocked(api.writeFile).mockReset();
        vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

        await setStatus(REF, status);
        if (step === 'redo') await undo();
        const before = historySize();
        vi.mocked(api.writeFile).mockRejectedValueOnce(new ApiError(0, 'The server could not be reached', null));

        expect(await (step === 'undo' ? undo() : redo())).toBe(false);
        expect(historySize()).toEqual(before);

        expect(await (step === 'undo' ? undo() : redo())).toBe(true);
        expect(step === 'undo' ? content() : getState().spec.sectionByRef.get(REF)?.status).toEqual(step === 'undo' ? THREE : status);
      }),
      { numRuns: 10 }
    );
  });
});
