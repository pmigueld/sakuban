import { describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import fc from 'fast-check';
import type { WriteFileRequest } from '../../core';
import { REFUSAL_TEXT, keepsItsSections, moveSection, parseChapter, shiftSectionLevel } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { reorderSection, shiftLevel } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';
import { chapterSources, file, flush } from './bugs-store-arbitraries';

const PATH = '01-doc.md';

function open(content: string): void {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file(PATH, content)]);
  mocked(api.writeFile).mockReset();
  mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
}

const titlesNow = (): string[] => (getState().spec.chapterByKey.get('01-doc')?.sections ?? []).map((section) => section.title).sort();

describe('a move that would swallow a section is refused (0ecd2fc)', () => {
  it('leaves every section addressable when a section is moved among its siblings, whatever the chapter holds', async () => {
    await fc.assert(
      fc.asyncProperty(chapterSources, fc.constantFrom<'up' | 'down'>('up', 'down'), fc.nat(), async (content, direction, pick) => {
        open(content);
        const before = parseChapter({ path: PATH, content });
        const was = before.sections.map((section) => section.title).sort();
        const section = before.sections[pick % before.sections.length];
        const naive = moveSection(before, section, direction);
        const refused = naive !== null && !keepsItsSections(before, naive);

        await reorderSection(section.ref, direction);
        await flush();

        expect(titlesNow()).toEqual(was);
        if (refused) {
          expect(api.writeFile).not.toHaveBeenCalled();
          expect(getState().notices.map((notice) => notice.text)).toContain(REFUSAL_TEXT.unsafe);
        } else if (naive !== null && naive !== content) {
          expect(mocked(api.writeFile).mock.calls[0][0].content).toBe(naive);
        }
        return titlesNow().length === was.length;
      }),
      { numRuns: 40 }
    );
  });

  it('leaves every section addressable when a section changes level, whatever the chapter holds', async () => {
    await fc.assert(
      fc.asyncProperty(chapterSources, fc.constantFrom<1 | -1>(1, -1), fc.nat(), async (content, delta, pick) => {
        open(content);
        const before = parseChapter({ path: PATH, content });
        const was = before.sections.map((section) => section.title).sort();
        const section = before.sections[pick % before.sections.length];
        const naive = shiftSectionLevel(before, section, delta);

        await shiftLevel(section.ref, delta);
        await flush();

        expect(titlesNow()).toEqual(was);
        if (naive !== null && naive !== content) expect(mocked(api.writeFile).mock.calls[0][0].content).toBe(naive);
        return titlesNow().length === was.length;
      }),
      { numRuns: 25 }
    );
  });
});
