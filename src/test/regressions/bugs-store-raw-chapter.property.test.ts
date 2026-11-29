import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Run, WriteFileRequest } from '../../core';
import { hashText } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    api: { ...original.api, writeFile: vi.fn(), renameFile: vi.fn(), runs: vi.fn(), agents: vi.fn(), startRuns: vi.fn() },
  };
});

import { api } from '../../api/client';
import { openRawChapter, openRun, renameChapter, setLayout, setView, startEditing } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';
import { file, flush } from './bugs-store-arbitraries';

const DOC = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');
const OTHER = ['# Else <!-- section:id="else" -->', '', 'Elsewhere.'].join('\n');

const runOf = (id: string, sectionRef: string) => ({ id, sectionRef, status: 'succeeded', createdAt: '2026-11-27T00:00:00.000Z' }) as Run;

type Way = 'ledger' | 'compare' | 'layout' | 'edit' | 'run' | 'other' | 'close';

const leaveBy = (way: Way): void => {
  if (way === 'ledger') setView('ledger');
  else if (way === 'compare') setView('compare');
  else if (way === 'layout') setLayout('columns');
  else if (way === 'edit') startEditing('01-doc#two');
  else if (way === 'run') openRun('run-two');
  else if (way === 'other') openRawChapter('02-other');
  else openRawChapter(null);
};

const reached = (way: Way): boolean => {
  const state = getState();
  if (way === 'ledger') return state.view === 'ledger';
  if (way === 'compare') return state.view === 'compare';
  if (way === 'layout') return state.layout === 'columns';
  if (way === 'edit') return state.selectedRef === '01-doc#two';
  if (way === 'run') return state.openRunId === 'run-two';
  if (way === 'other') return state.rawChapterKey === '02-other';
  return state.rawChapterKey === null && state.editSession === null;
};

const WAYS = fc.constantFrom<Way>('ledger', 'compare', 'layout', 'edit', 'run', 'other', 'close');

const DRAFTS = fc.constantFrom(
  `${DOC}\n\n## Added\n\nA paragraph added as raw text.`,
  `${DOC.replace('First.', 'First, rewritten.')}`,
  `${DOC}\n\nA closing note.`
);

function open(): void {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-doc.md', DOC), file('02-other.md', OTHER)]);
  setState({ runs: [runOf('run-two', '01-doc#two')], layout: 'columns' });
  window.history.replaceState(null, '', '#/');
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
  vi.mocked(api.renameFile).mockReset();
  vi.mocked(api.runs).mockResolvedValue([]);
  vi.mocked(api.agents).mockResolvedValue([]);
}

describe('the raw text of a chapter is an editing session like any other (a67f30a)', () => {
  it('saves the raw text before any way out of it, whichever way the author leaves', async () => {
    await fc.assert(
      fc.asyncProperty(WAYS, DRAFTS, async (way, draft) => {
        open();
        openRawChapter('01-doc');
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: draft });

        leaveBy(way);
        await flush();
        await flush();

        expect(api.writeFile).toHaveBeenCalledTimes(1);
        expect(vi.mocked(api.writeFile).mock.calls[0][0]).toEqual({ path: '01-doc.md', content: draft, baseHash: hashText(DOC) });
        expect(actor.getSnapshot().matches('closed')).toBe(true);
        expect(reached(way)).toBe(true);
        return true;
      }),
      { numRuns: 16 }
    );
  });

  it('keeps the raw text and gives the reason when the save is refused, and stays where it was', async () => {
    await fc.assert(
      fc.asyncProperty(WAYS, fc.constantFrom('The disk is full', 'The file is read-only'), DRAFTS, async (way, reason, draft) => {
        open();
        openRawChapter('01-doc');
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: draft });
        vi.mocked(api.writeFile).mockRejectedValue(new Error(reason));

        leaveBy(way);
        await flush();
        await flush();

        const snapshot = actor.getSnapshot();
        expect(snapshot.matches({ editing: 'refused' })).toBe(true);
        expect(snapshot.context).toMatchObject({ body: draft, refusal: reason });
        expect(reached(way)).toBe(false);
        expect(getState()).toMatchObject({ rawChapterKey: '01-doc', editSession: { what: 'chapter' } });
        return true;
      }),
      { numRuns: 16 }
    );
  });

  it('asks before Escape discards the raw text, and closes only on a discard that follows', async () => {
    await fc.assert(
      fc.asyncProperty(DRAFTS, async (draft) => {
        open();
        openRawChapter('01-doc');
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: draft });

        actor.send({ type: 'ESCAPE' });
        expect(actor.getSnapshot().matches({ editing: 'confirmingDiscard' })).toBe(true);
        expect(actor.getSnapshot().context.body).toBe(draft);
        expect(getState().rawChapterKey).toBe('01-doc');

        actor.send({ type: 'KEEP' });
        expect(actor.getSnapshot().matches({ editing: 'writing' })).toBe(true);
        expect(actor.getSnapshot().context.body).toBe(draft);

        actor.send({ type: 'ESCAPE' });
        actor.send({ type: 'DISCARD' });
        expect(actor.getSnapshot().matches('closed')).toBe(true);
        expect(api.writeFile).not.toHaveBeenCalled();
        return true;
      }),
      { numRuns: 10 }
    );
  });

  it('refuses to write over a chapter that changed on disk while the raw text was open', async () => {
    await fc.assert(
      fc.asyncProperty(DRAFTS, fc.constantFrom('Someone else wrote this.', 'A different chapter body.'), async (draft, theirs) => {
        open();
        openRawChapter('01-doc');
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: draft });
        setFiles([file('01-doc.md', theirs), file('02-other.md', OTHER)]);

        actor.send({ type: 'SAVE' });
        await flush();
        await flush();

        expect(actor.getSnapshot().matches({ editing: 'refused' })).toBe(true);
        expect(actor.getSnapshot().context.refusal).toMatch(/changed on disk while you were editing/);
        expect(actor.getSnapshot().context.body).toBe(draft);
        expect(api.writeFile).not.toHaveBeenCalled();
        expect(getState().files.find((candidate) => candidate.path === '01-doc.md')?.content).toBe(theirs);
        return true;
      }),
      { numRuns: 10 }
    );
  });

  it('saves the open section before its chapter is renamed, and renames nothing when the save is refused', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('A longer run.', 'Runs and branches.'), fc.boolean(), async (text, refused) => {
        open();
        vi.mocked(api.renameFile).mockImplementation(async (_from, to) => ({ file: file(to, getState().files[0].content), rewritten: [], skipped: [] }));
        startEditing('01-doc#one');
        getState().editSession!.actor.send({ type: 'BODY', value: text });
        if (refused) vi.mocked(api.writeFile).mockRejectedValue(new Error('The disk is full'));

        await renameChapter('01-doc', '02-moved.md');
        await flush();
        await flush();

        if (refused) {
          expect(api.renameFile).not.toHaveBeenCalled();
          expect(getState().spec.chapterByKey.has('01-doc')).toBe(true);
          expect(getState().editingRef).toBe('01-doc#one');
          expect(getState().editSession!.actor.getSnapshot().context.body).toBe(text);
        } else {
          expect(api.writeFile).toHaveBeenCalledTimes(1);
          expect(vi.mocked(api.writeFile).mock.calls[0][0].content).toContain(text);
          expect(api.renameFile).toHaveBeenCalledTimes(1);
          expect(getState().spec.chapterByKey.has('02-moved')).toBe(true);
          expect(getState().editSession).toBeNull();
        }
        return true;
      }),
      { numRuns: 10 }
    );
  });
});
