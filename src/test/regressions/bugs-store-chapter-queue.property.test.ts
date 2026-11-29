import { describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import fc from 'fast-check';
import type { SectionStatus, WriteFileRequest } from '../../core';
import {
  hashText,
  insertSection,
  parseChapter,
  replaceSectionSource,
  sectionSource,
  setSectionStatus,
  structuralDamage,
} from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), startRuns: vi.fn() } };
});

import { ApiError, api } from '../../api/client';
import { addSection, saveSectionSource, setStatus, undo } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';
import { STATUSES, chapterSources, file, flush } from './bugs-store-arbitraries';

const PATH = '01-doc.md';
const KEY = '01-doc';

function open(content: string): void {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file(PATH, content)]);
  mocked(api.writeFile).mockReset();
  mocked(api.startRuns).mockReset();
}

interface Server {
  conflicts: number;
  write: (body: WriteFileRequest) => Promise<{ file: ReturnType<typeof file> }>;
}

function contentServing(initial: string): Server {
  const held = new Map([[PATH, initial]]);
  return {
    conflicts: 0,
    async write(body: WriteFileRequest) {
      const current = held.get(body.path);
      if (body.baseHash !== null && current !== undefined && hashText(current) !== body.baseHash) {
        this.conflicts += 1;
        throw new ApiError(409, 'The chapter changed on disk', { error: 'conflict', file: file(body.path, current) });
      }
      held.set(body.path, body.content);
      return { file: file(body.path, body.content) };
    },
  };
}

function replay(content: string, steps: Array<{ id: string; status: SectionStatus }>): string {
  let chapter = parseChapter({ path: PATH, content });
  let out = content;
  for (const step of steps) {
    const section = chapter.sections.find((candidate) => candidate.id === step.id);
    if (!section) continue;
    out = setSectionStatus(chapter, section, step.status);
    chapter = parseChapter({ path: PATH, content: out });
  }
  return out;
}

const EDITS = fc.array(fc.record({ section: fc.nat(), status: fc.constantFrom<SectionStatus>(...STATUSES) }), {
  minLength: 2,
  maxLength: 5,
});

describe('apply edits to a chapter one at a time (7201068)', () => {
  it('answers every write against the text the one before it left, whatever order the server answers in', async () => {
    await fc.assert(
      fc.asyncProperty(chapterSources, fc.scheduler(), EDITS, async (content, scheduler, drafts) => {
        open(content);
        const server = contentServing(content);
        mocked(api.writeFile).mockImplementation(scheduler.scheduleFunction(server.write));
        const sections = parseChapter({ path: PATH, content }).sections;
        const steps = drafts.map((draft) => ({ id: sections[draft.section % sections.length].id, status: draft.status }));

        const asked = steps.map((step) => setStatus(`${KEY}#${step.id}`, step.status));
        await flush();
        await scheduler.waitIdle();
        await Promise.all(asked);

        expect(server.conflicts).toBe(0);
        expect(getState().notices).toEqual([]);
        expect(getState().spec.chapterByKey.get(KEY)?.content).toBe(replay(content, steps));
        for (const step of steps) expect(getState().spec.sectionByRef.get(`${KEY}#${step.id}`)?.status).toBeDefined();
        return true;
      }),
      { numRuns: 18 }
    );
  });
});

describe('an edit that waited for an undo goes before one asked after it (5827021)', () => {
  it('applies the waiting edits first and the later ones last, so the edit asked last wins', async () => {
    await fc.assert(
      fc.asyncProperty(
        chapterSources,
        fc.nat(),
        fc.array(fc.constantFrom<SectionStatus>(...STATUSES), { minLength: 1, maxLength: 3 }),
        fc.array(fc.constantFrom<SectionStatus>(...STATUSES), { minLength: 1, maxLength: 3 }),
        fc.scheduler(),
        async (content, pick, during, after, scheduler) => {
          open(content);
          const server = contentServing(content);
          mocked(api.writeFile).mockImplementation(scheduler.scheduleFunction(server.write));
          const sections = parseChapter({ path: PATH, content }).sections;
          const section = sections[pick % sections.length];
          const ref = `${KEY}#${section.id}`;

          const baseline = setStatus(ref, during[0] === 'ready' ? 'done' : 'ready');
          await scheduler.waitIdle();
          await baseline;
          const undoing = undo();
          await flush();
          const waited = during.map((status) => setStatus(ref, status));
          await scheduler.waitNext(1);
          expect(await undoing).toBe(true);
          const later = after.map((status) => setStatus(ref, status));
          await scheduler.waitIdle();
          await Promise.all([...waited, ...later]);

          const steps = [
            ...during.filter((status, index) => index === 0 || status !== during[index - 1]).map((status) => ({ id: section.id, status })),
            ...after.filter((status, index) => index === 0 || status !== after[index - 1]).map((status) => ({ id: section.id, status })),
          ];
          expect(getState().spec.chapterByKey.get(KEY)?.content).toBe(replay(content, steps));
          expect(getState().notices).toEqual([]);
          return true;
        }
      ),
      { numRuns: 18 }
    );
  });
});

describe('close three gaps found in review of the session and the edit queue (59ffe6d)', () => {
  it('checks a save against the text it is written into, so an edit queued ahead cannot add a section for it to swallow', async () => {
    await fc.assert(
      fc.asyncProperty(
        chapterSources,
        fc.array(fc.constantFrom('```', '```js', '~~~', '<!--', 'A plain sentence.'), { minLength: 1, maxLength: 3 }),
        fc.scheduler(),
        async (content, suffix, scheduler) => {
          const chapter0 = parseChapter({ path: PATH, content });
          fc.pre(chapter0.sections.length >= 2);
          const last = chapter0.sections[chapter0.sections.length - 1];
          const base = sectionSource(chapter0, last);
          const draft = `${base}\n${suffix.join('\n')}`;

          const afterAdd = insertSection(chapter0, { after: last, asChild: false }).content;
          const chapter1 = parseChapter({ path: PATH, content: afterAdd });
          fc.pre(chapter1.sections.some((candidate) => candidate.title === 'New section'));
          const moved = chapter1.sections.find((candidate) => candidate.id === last.id);
          const sameText = moved !== undefined && sectionSource(chapter1, moved) === base;
          const next = sameText ? replaceSectionSource(chapter1, moved, draft) : null;
          const damage = next === null ? [] : structuralDamage(chapter1, parseChapter({ path: PATH, content: next }), last.id);
          const refused = !sameText || damage.length > 0;

          open(content);
          const server = contentServing(content);
          mocked(api.writeFile).mockImplementation(scheduler.scheduleFunction(server.write));

          const held = setStatus(`${KEY}#${chapter0.sections[0].id}`, 'ready');
          const adding = addSection(`${KEY}#${last.id}`, false);
          const saving = saveSectionSource(`${KEY}#${last.id}`, base, draft);
          await flush();
          await scheduler.waitIdle();
          const outcome = await saving;
          await Promise.all([held, adding]);

          const titles = (getState().spec.chapterByKey.get(KEY)?.sections ?? []).map((section) => section.title);
          expect(outcome.saved).toBe(!refused);
          expect(titles).toEqual(chapter1.sections.map((section) => section.title));
          if (damage.length > 0) expect(outcome.saved ? '' : String(outcome.reason)).toMatch(/would swallow the sections after it/);
          return true;
        }
      ),
      { numRuns: 24 }
    );
  });
});
