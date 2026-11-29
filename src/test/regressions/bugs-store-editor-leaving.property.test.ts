import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Run, WriteFileRequest } from '../../core';
import { parseHeadingLine } from '../../core';
import { draftSource, firstChapterSource, openSection, titleText } from '../../lib/sectionDraft';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), startRuns: vi.fn() } };
});

import { api } from '../../api/client';
import { openRawChapter, openRun, select, setView, startEditing } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';
import { file, flush } from './bugs-store-arbitraries';

const RUNS = '01-doc#one';
const AGENTS = '01-doc#two';
const DOC = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');
const OTHER = ['# Else <!-- section:id="else" -->', '', 'Elsewhere.'].join('\n');

const runOf = (id: string, sectionRef: string) => ({ id, sectionRef, status: 'succeeded', createdAt: '2026-11-27T00:00:00.000Z' }) as Run;

type Destination = 'ledger' | 'compare' | 'select' | 'edit' | 'raw' | 'run';

const go = (destination: Destination): void => {
  if (destination === 'ledger') setView('ledger');
  else if (destination === 'compare') setView('compare');
  else if (destination === 'select') select(AGENTS, { scroll: true });
  else if (destination === 'edit') startEditing(AGENTS);
  else if (destination === 'raw') openRawChapter('02-other');
  else openRun('run-two');
};

const arrived = (destination: Destination): boolean => {
  const state = getState();
  if (destination === 'ledger') return state.view === 'ledger';
  if (destination === 'compare') return state.view === 'compare';
  if (destination === 'select' || destination === 'edit') return state.selectedRef === AGENTS;
  if (destination === 'raw') return state.rawChapterKey === '02-other';
  return state.openRunId === 'run-two' && state.selectedRef === AGENTS;
};

function open(): void {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-doc.md', DOC), file('02-other.md', OTHER)]);
  setState({ runs: [runOf('run-two', AGENTS)] });
  window.history.replaceState(null, '', '#/');
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.startRuns).mockReset();
}

const DESTINATIONS = fc.constantFrom<Destination>('ledger', 'compare', 'select', 'edit', 'raw', 'run');

describe('nothing leaves the editor behind, and a refusal gives its reason (ec8a7da)', () => {
  it('enters a destination only after the open text is saved, whichever destination it is', async () => {
    await fc.assert(
      fc.asyncProperty(DESTINATIONS, async (destination) => {
        open();
        startEditing(RUNS);
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: 'A longer run.' });
        let release!: () => void;
        vi.mocked(api.writeFile).mockImplementationOnce(
          (body: WriteFileRequest) =>
            new Promise((resolve) => {
              release = () => resolve({ file: file(body.path, body.content) });
            })
        );

        go(destination);
        await flush();
        expect(arrived(destination)).toBe(false);
        expect(getState().editSession).not.toBeNull();
        expect(getState().editingRef).toBe(RUNS);

        release();
        await flush();
        await flush();
        expect(api.writeFile).toHaveBeenCalledTimes(1);
        expect(vi.mocked(api.writeFile).mock.calls[0][0].content).toContain('A longer run.');
        expect(actor.getSnapshot().matches('closed')).toBe(true);
        expect(arrived(destination)).toBe(true);
        return true;
      }),
      { numRuns: 14 }
    );
  });

  it('keeps the editor and the reason, and stays put, when the save is refused', async () => {
    await fc.assert(
      fc.asyncProperty(DESTINATIONS, fc.constantFrom('The disk is full', 'The file is read-only'), async (destination, reason) => {
        open();
        startEditing(RUNS);
        const actor = getState().editSession!.actor;
        actor.send({ type: 'BODY', value: 'Text the disk will not take.' });
        vi.mocked(api.writeFile).mockRejectedValue(new Error(reason));

        go(destination);
        await flush();
        await flush();

        const snapshot = getState().editSession!.actor.getSnapshot();
        expect(snapshot.matches({ editing: 'refused' })).toBe(true);
        expect(snapshot.context).toMatchObject({ body: 'Text the disk will not take.', refusal: reason });
        expect(arrived(destination)).toBe(false);
        expect(getState()).toMatchObject({ view: 'document', selectedRef: RUNS, editingRef: RUNS, rawChapterKey: null });
        expect(getState().notices).toEqual([]);
        return true;
      }),
      { numRuns: 14 }
    );
  });

  it('puts the address on the section whose editor opens after another was saved', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('First edit.', 'Second edit.', 'A line beside it.'), async (text) => {
        open();
        startEditing(RUNS);
        getState().editSession!.actor.send({ type: 'BODY', value: text });
        vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

        startEditing(AGENTS);
        await flush();
        await flush();

        expect(window.location.hash).toBe(`#/s/${AGENTS}`);
        expect(getState().editingRef).toBe(AGENTS);
        return true;
      }),
      { numRuns: 10 }
    );
  });

  it('keeps a marker typed or pasted into a title out of the heading line', () => {
    const titles = fc
      .tuple(
        fc.constantFrom('Runs', 'Saving a link', ''),
        fc.boolean(),
        fc.constantFrom('', 'and more'),
        fc.constantFrom('', '<!-- section:id="hacked" -->', '<!-- card:id="mine" -->', 'middle <!-- note --> text')
      )
      .map(([start, spaced, end, comment]) => [start, comment, end].filter((part) => part !== '').join(spaced ? ' ' : ''));

    fc.assert(
      fc.property(titles, fc.constantFrom('', 'A body.'), (title, body) => {
        const section = openSection('## Old\n\nText.');
        const heading = parseHeadingLine(draftSource(section, { title, body }).split('\n')[0]);
        expect(heading?.marker ?? null).toBeNull();
        expect(heading?.title).toBe(titleText(title));
        const chapter = parseHeadingLine(firstChapterSource({ title, body }).split('\n')[0]);
        expect(chapter?.marker ?? null).toBeNull();
        expect(chapter?.title).toBe(titleText(title));
        return titleText(title).includes('<!--') === false;
      }),
      { numRuns: 100 }
    );
  });
});
