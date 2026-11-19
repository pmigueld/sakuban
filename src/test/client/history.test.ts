import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpecFileData, WorkspaceSnapshot, WriteFileRequest } from '../../core';
import { hashText } from '../../core';

// Keep the real ApiError and the rest of the client; the writes and the workspace open are under the test's control.
vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return {
    ...original,
    api: { ...original.api, writeFile: vi.fn(), workspace: vi.fn(), runs: vi.fn(), agents: vi.fn() },
  };
});

import { api } from '../../api/client';
import { dropSection, loadWorkspace, redo, removeSection, reorderSection, resetSession, select, setStatus, shiftLevel, undo } from '../../store/actions';
import { historySize } from '../../store/history';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

// Three top-level sections, the first with a subsection, so that each edit below really changes the text.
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

const STALE_UNDO = 'That chapter has changed since, so the edit was not undone. Nothing was overwritten.';

/** Lets every queued microtask run, so a write that should not have started yet would have done so. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const content = () => getState().spec.chapterByKey.get('01-one')?.content;

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', THREE)]);
  vi.mocked(api.writeFile).mockReset();
  // The server answers each write with the text it was given, hashed, as it would on disk.
  vi.mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
});

describe('undo', () => {
  it('restores the exact text before a level change, and selects the section that was selected before', async () => {
    select('01-one#two');
    await shiftLevel('01-one#two', -1);
    const shifted = vi.mocked(api.writeFile).mock.calls[0][0].content;
    select('01-one#three');

    expect(await undo()).toBe(true);

    expect(content()).toBe(THREE);
    expect(vi.mocked(api.writeFile).mock.calls[1][0].baseHash).toBe(hashText(shifted));
    expect(getState().selectedRef).toBe('01-one#two');
  });

  it.each([
    ['a reorder', () => reorderSection('01-one#three', 'up')],
    ['a status change', () => setStatus('01-one#one', 'ready')],
    ['a drop into another section', () => dropSection('01-one#three', '01-one#one', 'child')],
  ])('restores the exact text after %s', async (_name, edit) => {
    await edit();
    expect(content()).not.toBe(THREE);

    expect(await undo()).toBe(true);
    expect(content()).toBe(THREE);
  });

  it('brings a removed section back and selects it', async () => {
    select('01-one#two');
    await removeSection('01-one#two');
    expect(getState().spec.sectionByRef.has('01-one#two')).toBe(false);

    expect(await undo()).toBe(true);

    expect(content()).toBe(THREE);
    expect(getState().spec.sectionByRef.has('01-one#two')).toBe(true);
    expect(getState().selectedRef).toBe('01-one#two');
  });

  it('undoes two edits in a row, newest first', async () => {
    await setStatus('01-one#one', 'ready');
    await setStatus('01-one#two', 'done');

    expect(await undo()).toBe(true);
    expect(content()).toContain('status="ready"');
    expect(content()).not.toContain('status="done"');

    expect(await undo()).toBe(true);
    expect(content()).toBe(THREE);
  });

  it('waits for an edit still being written, then undoes that edit', async () => {
    let release!: () => void;
    vi.mocked(api.writeFile).mockImplementationOnce(
      (body: WriteFileRequest) =>
        new Promise((resolve) => {
          release = () => resolve({ file: file(body.path, body.content) });
        })
    );
    const edit = shiftLevel('01-one#two', -1);
    await settle();
    expect(api.writeFile).toHaveBeenCalledTimes(1);

    const undoing = undo();
    await settle();
    expect(api.writeFile).toHaveBeenCalledTimes(1);

    release();
    await edit;
    expect(await undoing).toBe(true);
    expect(content()).toBe(THREE);
  });

  // Found in review: an edit asked for after the undo ran ahead of it, the undo then found the chapter
  // changed and dropped the entry, and the first edit could never be undone.
  it('goes before an edit asked for after it, so neither is lost', async () => {
    let release!: () => void;
    vi.mocked(api.writeFile).mockImplementationOnce(
      (body: WriteFileRequest) =>
        new Promise((resolve) => {
          release = () => resolve({ file: file(body.path, body.content) });
        })
    );
    const first = setStatus('01-one#one', 'ready');
    await settle();
    const undoing = undo();
    const second = setStatus('01-one#one', 'done');
    await settle();

    release();
    await first;
    expect(await undoing).toBe(true);
    await second;

    // The undo took back the first edit, and the second was then made on the text it left.
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('done');
    expect(getState().notices).toEqual([]);
    expect(await undo()).toBe(true);
    expect(content()).toBe(THREE);
  });

  // Found in review: an edit that waited for an undo was let into its queue a turn after the undo
  // finished, so one asked right after awaiting the undo went first, and the last edit did not win.
  it('lets an edit that waited for an undo in before one asked after the undo finished', async () => {
    await setStatus('01-one#one', 'ready');
    let release!: () => void;
    vi.mocked(api.writeFile).mockImplementationOnce(
      (body: WriteFileRequest) =>
        new Promise((resolve) => {
          release = () => resolve({ file: file(body.path, body.content) });
        })
    );
    const undoing = undo();
    await settle();
    const waited = setStatus('01-one#one', 'done');
    release();
    await undoing;
    const after = setStatus('01-one#one', 'ready');
    await Promise.all([waited, after]);

    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
    expect(await undo()).toBe(true);
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('done');
    expect(await undo()).toBe(true);
    expect(content()).toBe(THREE);
    expect(getState().notices).toEqual([]);
  });

  it('undoes the edit made last, even when an earlier one to another chapter finished writing later', async () => {
    setFiles([file('01-one.md', THREE), file('02-two.md', THREE.replace(/one|two|three/g, (id) => `${id}-b`))]);
    let release!: () => void;
    vi.mocked(api.writeFile).mockImplementationOnce(
      (body: WriteFileRequest) =>
        new Promise((resolve) => {
          release = () => resolve({ file: file(body.path, body.content) });
        })
    );
    const slow = setStatus('01-one#one', 'ready');
    await settle();
    await setStatus('02-two#one-b', 'done');
    release();
    await slow;

    expect(await undo()).toBe(true);
    expect(getState().spec.sectionByRef.get('02-two#one-b')?.status).toBeNull();
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
  });

  it('keeps the edit when the write fails, so the undo can be tried again', async () => {
    await setStatus('01-one#one', 'ready');
    const original = await vi.importActual<typeof import('../../api/client')>('../../api/client');
    vi.mocked(api.writeFile).mockRejectedValueOnce(new original.ApiError(0, 'The server could not be reached', null));

    expect(await undo()).toBe(false);
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
    expect(historySize()).toEqual({ undo: 1, redo: 0 });

    expect(await undo()).toBe(true);
    expect(content()).toBe(THREE);
  });

  it('keeps the undone edit when redoing it fails, so the redo can be tried again', async () => {
    await setStatus('01-one#one', 'ready');
    await undo();
    const original = await vi.importActual<typeof import('../../api/client')>('../../api/client');
    vi.mocked(api.writeFile).mockRejectedValueOnce(new original.ApiError(0, 'The server could not be reached', null));

    expect(await redo()).toBe(false);
    expect(historySize()).toEqual({ undo: 0, redo: 1 });
    expect(await redo()).toBe(true);
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
  });

  it('writes nothing and drops the edit when the chapter changed on disk since', async () => {
    await setStatus('01-one#one', 'ready');
    // Someone else rewrote the chapter after the edit landed.
    setFiles([file('01-one.md', `${THREE}\n\nAdded elsewhere.`)]);

    expect(await undo()).toBe(false);

    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(getState().notices.map((notice) => notice.text)).toContain(STALE_UNDO);
    expect(historySize()).toEqual({ undo: 0, redo: 0 });
  });

  it('returns false without a notice when there is nothing to undo', async () => {
    expect(await undo()).toBe(false);
    expect(getState().notices).toEqual([]);
  });
});

describe('redo', () => {
  it('applies the edit again and selects where the reader was when they undid it', async () => {
    select('01-one#one');
    await setStatus('01-one#one', 'ready');
    select('01-one#two');
    await undo();
    expect(getState().selectedRef).toBe('01-one#one');

    expect(await redo()).toBe(true);

    expect(content()).toContain('status="ready"');
    expect(getState().selectedRef).toBe('01-one#two');
  });

  it('is empty after a new edit is made following an undo', async () => {
    await setStatus('01-one#one', 'ready');
    await undo();
    await setStatus('01-one#three', 'done');

    expect(await redo()).toBe(false);
    expect(content()).toContain('status="done"');
  });
});

describe('what is recorded', () => {
  it('does not record an edit that changes nothing', async () => {
    await setStatus('01-one#one', 'ready');
    expect(historySize().undo).toBe(1);

    await setStatus('01-one#one', 'ready');
    expect(historySize().undo).toBe(1);
  });

  it('does not record undo or redo themselves', async () => {
    await setStatus('01-one#one', 'ready');

    await undo();
    expect(historySize()).toEqual({ undo: 0, redo: 1 });

    await redo();
    expect(historySize()).toEqual({ undo: 1, redo: 0 });
  });

  it('keeps at most 100 edits, forgetting the oldest first', async () => {
    for (let i = 0; i < 101; i++) {
      await setStatus('01-one#one', i % 2 === 0 ? 'ready' : 'done');
    }
    expect(historySize().undo).toBe(100);
  });

  it('forgets everything when a workspace is opened again', async () => {
    await setStatus('01-one#one', 'ready');
    expect(historySize().undo).toBe(1);

    const snapshot: WorkspaceSnapshot = {
      name: 'ws',
      root: '/ws',
      specDir: 'spec',
      git: null,
      files: [file('01-one.md', THREE)],
      runs: { available: false, reason: null }, runMode: 'execute',
    };
    vi.mocked(api.workspace).mockResolvedValue(snapshot);
    vi.mocked(api.runs).mockResolvedValue([]);
    vi.mocked(api.agents).mockResolvedValue([]);
    resetSession();
    await loadWorkspace();

    expect(historySize()).toEqual({ undo: 0, redo: 0 });
  });
});
