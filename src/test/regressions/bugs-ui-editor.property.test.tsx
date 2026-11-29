import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createActor } from 'xstate';
import type { SpecFileData, WriteFileRequest } from '../../core';
import { hashText } from '../../core';
import App from '../../App';
import { openFirstCard, setView, startEditing } from '../../store/actions';
import { editSessionMachine } from '../../store/editSessionMachine';
import { getState, resetState, setFiles } from '../../store/store';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

vi.mock('../../store/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/actions')>();
  return { ...actual, loadWorkspace: vi.fn(async () => undefined), connect: vi.fn(() => () => undefined) };
});

import { api } from '../../api/client';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ENGINE = ['# Engine', 'Intro.', '## Runs', 'A run starts here.', ''].join('\n\n');

const titleArb = fc
  .array(fc.constantFrom('shelf', 'bookmark', 'atlas', 'notes', 'ledger'), { minLength: 1, maxLength: 2 })
  .map((words) => words.join(' '));

const commentArb = fc
  .tuple(fc.constantFrom('section:id="x"', ' status="ready" ', '', 'a note'), fc.boolean())
  .map(([body, closed]) => (closed ? `<!--${body}-->` : `<!--${body}`));
const blankTitleArb = fc
  .array(fc.oneof(commentArb, fc.constantFrom('', ' ', '\n', '\t', '  ')), { minLength: 1, maxLength: 5 })
  .map((parts) => parts.join(''));
const titledArb = fc.tuple(titleArb, fc.array(commentArb, { maxLength: 2 })).map(([title, comments]) => `${title} ${comments.join(' ')}`);

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([]);
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
  localStorage.clear();
});

afterEach(cleanup);

describe('the first card keeps where the author was going (781dab3)', () => {
  it('lands where the author asked to go after saving, with the new chapter’s section selected', async () => {
    await fc.assert(
      fc.asyncProperty(titleArb, fc.constantFrom('ledger', 'compare') as fc.Arbitrary<'ledger' | 'compare'>, async (title, destination) => {
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([]);
        vi.mocked(api.writeFile).mockClear();
        openFirstCard();
        getState().editSession!.actor.send({ type: 'TITLE', value: title });
        setView(destination);
        await settle();
        expect(vi.mocked(api.writeFile)).toHaveBeenCalledTimes(1);
        expect(getState().view).toBe(destination);
        expect(getState().selectedRef).toBe(`00-${title.replace(/\s+/g, '-')}#${title.replace(/\s+/g, '-')}`);
        expect(getState().editSession).toBeNull();
        expect(getState().notices).toEqual([]);
      }),
      { numRuns: 8 }
    );
  });

  it('asks for a title when the title holds nothing but a comment', () => {
    fc.assert(
      fc.property(blankTitleArb, (title) => {
        const actor = createActor(editSessionMachine, { input: { title: '', body: '' } });
        actor.start();
        actor.send({ type: 'TITLE', value: title });
        actor.send({ type: 'SAVE' });
        expect(actor.getSnapshot().matches({ editing: 'untitled' })).toBe(true);
        actor.stop();
      }),
      { numRuns: 25 }
    );
  });

  it('accepts a title with a word outside its comments', () => {
    fc.assert(
      fc.property(titledArb, (title) => {
        const actor = createActor(editSessionMachine, { input: { title: '', body: '' } });
        actor.start();
        actor.send({ type: 'TITLE', value: title });
        actor.send({ type: 'SAVE' });
        expect(actor.getSnapshot().matches({ editing: 'untitled' })).toBe(false);
        actor.stop();
      }),
      { numRuns: 25 }
    );
  });

  it('ends in reading mode however many presses a slow save takes', { timeout: 20_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const presses of [2, 4]) {
          cleanup();
          resetState({ phase: 'ready', connected: true, layout: 'columns', view: 'document' });
          setFiles([file('01-engine.md', ENGINE)]);
          localStorage.clear();
          let release!: () => void;
          vi.mocked(api.writeFile).mockImplementationOnce(
            (body: WriteFileRequest) =>
              new Promise((resolve) => {
                release = () => resolve({ file: file(body.path, body.content) });
              })
          );

          render(<App />);
          act(() => startEditing('01-engine#runs'));
          act(() => getState().editSession!.actor.send({ type: 'BODY', value: 'A run starts here, and keeps going.' }));
          const button = screen.getByRole('button', { name: 'Reading mode' });
          for (let press = 0; press < presses; press += 1) act(() => fireEvent.click(button));
          await act(async () => {
            await settle();
          });

          await act(async () => {
            release();
            await settle();
          });
          expect(screen.getByRole('button', { name: 'Reading mode' })).toHaveAttribute('aria-pressed', 'true');
          cleanup();
        }
      }),
      { numRuns: 1 }
    );
  });
});
