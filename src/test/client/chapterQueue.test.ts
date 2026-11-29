import { beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import type { SpecFileData, WriteFileRequest } from '../../core';
import { hashText, sectionSource } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { addSection, saveSectionSource, setStatus } from '../../store/actions';
import { getState, resetState, setFiles, setState, subscribe } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ONE = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');
const OTHER = ['# Other <!-- section:id="other" -->', '', 'Elsewhere.'].join('\n');

interface PendingWrite {
  body: WriteFileRequest;
  resolve(): void;
}

let pending: PendingWrite[] = [];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', ONE), file('02-other.md', OTHER)]);
  pending = [];
  mocked(api.writeFile).mockReset();
  mocked(api.writeFile).mockImplementation(
    (body) =>
      new Promise((resolve) => {
        pending.push({
          body,
          resolve: () => resolve({ file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 } }),
        });
      })
  );
});

describe('edits to a chapter', () => {
  it('keeps selection with a newly named placeholder when another placeholder follows', async () => {
    setFiles([file('01-one.md', '# New section\n\n# New section')]);
    const ref = '01-one#new-section';
    setState({ selectedRef: ref, editingRef: ref, viewRef: ref });
    window.history.replaceState(null, '', `#/s/${ref}`);
    const selectedTitles: Array<string | undefined> = [];
    const stop = subscribe(() => {
      const state = getState();
      selectedTitles.push(state.spec.sectionByRef.get(state.selectedRef!)?.title);
    });
    try {
      const save = saveSectionSource(ref, '# New section', '# Saving a link');
      await settle();
      pending[0]?.resolve();
      expect(await save).toEqual({ saved: true });
    } finally {
      stop();
    }
    const renamed = '01-one#saving-a-link';
    expect(getState().selectedRef).toBe(renamed);
    expect(getState().viewRef).toBe(renamed);
    expect(getState().editingRef).toBe(renamed);
    expect(window.location.hash).toBe(`#/s/${renamed}`);
    expect(selectedTitles).not.toContain(undefined);
    expect(getState().notices).toEqual([]);
    expect(getState().spec.sections.map(s => s.title)).toEqual(['Saving a link', 'New section']);
  });

  it('keeps the placeholder selected and editable if its new address cannot be written', async () => {
    setFiles([file('01-one.md', '# New section')]);
    const ref = '01-one#new-section';
    setState({ selectedRef: ref, editingRef: ref, viewRef: ref });
    window.history.replaceState(null, '', `#/s/${ref}`);
    mocked(api.writeFile).mockRejectedValue(new Error('Permission denied'));
    expect(await saveSectionSource(ref, '# New section', '# Saving a link')).toEqual({ saved: false, reason: 'Permission denied' });
    expect(getState().notices).toEqual([]);
    expect(getState()).toMatchObject({ selectedRef: ref, editingRef: ref, viewRef: ref });
    expect(window.location.hash).toBe(`#/s/${ref}`);
  });

  it('explains the heading limit without writing a sibling', async () => {
    setFiles([file('01-one.md', '###### Deep')]);
    mocked(api.writeFile).mockRejectedValue(new Error('unexpected write'));
    await addSection('01-one#deep', true);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().notices.at(-1)?.text).toMatch(/six heading levels/i);
  });

  it('takes turns, so the second is based on the text the first left', async () => {
    const first = setStatus('01-one#one', 'ready');
    const second = setStatus('01-one#two', 'done');

    await settle();
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);

    const firstContent = pending[0].body.content;
    pending[0].resolve();
    await first;
    await settle();

    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(pending[1].body.baseHash).toBe(hashText(firstContent));

    pending[1].resolve();
    await second;

    const chapter = getState().spec.chapterByKey.get('01-one');
    expect(chapter?.content).toContain('status="ready"');
    expect(chapter?.content).toContain('status="done"');
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
    expect(getState().spec.sectionByRef.get('01-one#two')?.status).toBe('done');
    expect(getState().notices).toEqual([]);
  });

  it('checks a save against the text it is written into, not the text it was asked for on', async () => {
    setFiles([file('01-one.md', `${ONE}\n`), file('02-other.md', OTHER)]);
    const chapter = getState().spec.chapterByKey.get('01-one')!;
    const base = sectionSource(chapter, chapter.sections[1]);

    const held = setStatus('01-one#one', 'ready');
    const adding = addSection('01-one#two', false);
    const saving = saveSectionSource('01-one#two', base, `${base}\n\`\`\`\nunclosed\n`);

    await settle();
    pending[0].resolve();
    await held;
    await settle();
    pending[1].resolve();
    await adding;
    await settle();
    pending[2]?.resolve();

    expect(await saving).toEqual({ saved: false, reason: expect.stringMatching(/would swallow the sections after it \(New section\)/) });
    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(getState().spec.chapterByKey.get('01-one')?.sections.map((section) => section.title)).toEqual(['One', 'Two', 'New section']);
    expect(getState().notices).toEqual([]);
  });

  it('does not hold up an edit to another chapter', async () => {
    const first = setStatus('01-one#one', 'ready');
    const second = setStatus('02-other#other', 'done');

    await settle();
    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(pending.map((write) => write.body.path).sort()).toEqual(['01-one.md', '02-other.md']);

    for (const write of pending) write.resolve();
    await Promise.all([first, second]);
    expect(getState().spec.sectionByRef.get('01-one#one')?.status).toBe('ready');
    expect(getState().spec.sectionByRef.get('02-other#other')?.status).toBe('done');
  });
});
