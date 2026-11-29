import { describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import fc from 'fast-check';
import type { SectionStatus, WriteFileRequest } from '../../core';
import { hashText, parseChapter, setSectionStatus } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { ApiError, api } from '../../api/client';
import { setStatus, undo } from '../../store/actions';
import { historySize } from '../../store/history';
import { getState, resetState, setFiles } from '../../store/store';
import { STATUSES, file, flush } from './bugs-store-arbitraries';

const CHAPTER = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');

function pathOf(index: number): string {
  return `0${index + 1}-part.md`;
}

function keyOf(index: number): string {
  return `0${index + 1}-part`;
}

function expectedAfter(status: SectionStatus): string {
  const chapter = parseChapter({ path: pathOf(0), content: CHAPTER });
  return setSectionStatus(chapter, chapter.sections[0], status);
}

interface Server {
  conflictCount: number;
  write: (body: WriteFileRequest) => Promise<{ file: ReturnType<typeof file> }>;
}

function contentServing(contents: Map<string, string>): Server {
  const server: Server = {
    conflictCount: 0,
    async write(body: WriteFileRequest) {
      const current = contents.get(body.path);
      if (body.baseHash !== null && current !== undefined && hashText(current) !== body.baseHash) {
        server.conflictCount += 1;
        throw new ApiError(409, 'The chapter changed on disk', { error: 'conflict', file: file(body.path, current) });
      }
      contents.set(body.path, body.content);
      return { file: file(body.path, body.content) };
    },
  };
  return server;
}

const EDITS = fc.array(fc.constantFrom<SectionStatus>(...STATUSES), { minLength: 2, maxLength: 4 });

describe('undo takes back the edit made last, not the write that finished last (572bec7)', () => {
  it('undoes the chapter whose edit was asked for last, however the chapters answer', async () => {
    await fc.assert(
      fc.asyncProperty(EDITS, fc.scheduler(), async (statuses, scheduler) => {
        const contents = new Map(statuses.map((_, index) => [pathOf(index), CHAPTER]));
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles(statuses.map((_, index) => file(pathOf(index), CHAPTER)));
        const server = contentServing(contents);
        mocked(api.writeFile).mockReset();
        mocked(api.writeFile).mockImplementation(scheduler.scheduleFunction(server.write));

        const asked = statuses.map((status, index) => setStatus(`${keyOf(index)}#one`, status));
        await flush();
        await scheduler.waitIdle();
        await Promise.all(asked);

        expect(server.conflictCount).toBe(0);
        statuses.forEach((status, index) => expect(getState().spec.chapterByKey.get(keyOf(index))?.content).toBe(expectedAfter(status)));

        const undoing = undo();
        await flush();
        await scheduler.waitIdle();
        expect(await undoing).toBe(true);

        const last = statuses.length - 1;
        expect(getState().spec.chapterByKey.get(keyOf(last))?.content).toBe(CHAPTER);
        statuses.slice(0, last).forEach((status, index) => expect(getState().spec.chapterByKey.get(keyOf(index))?.content).toBe(expectedAfter(status)));
        expect(historySize()).toEqual({ undo: statuses.length - 1, redo: 1 });
        return true;
      }),
      { numRuns: 25 }
    );
  });
});
