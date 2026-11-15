import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpecFileData, WriteFileRequest } from '../../core';
import { hashText, sectionSource } from '../../core';

// Keep the real ApiError and the rest of the client; only the write is under the test's control.
vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { addSection, saveSectionSource, setStatus } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ONE = ['# One <!-- section:id="one" -->', '', 'First.', '', '## Two <!-- section:id="two" -->', '', 'Second.'].join('\n');
const OTHER = ['# Other <!-- section:id="other" -->', '', 'Elsewhere.'].join('\n');

interface PendingWrite {
  body: WriteFileRequest;
  /** Answers the request the way the server would: the text it was given, hashed. */
  resolve(): void;
}

let pending: PendingWrite[] = [];

/** Lets every queued microtask run, so a write that should not have started yet would have done so. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', ONE), file('02-other.md', OTHER)]);
  pending = [];
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(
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
    // Nobody else touched the file, so nothing was reported as a conflict.
    expect(getState().notices).toEqual([]);
  });

  it('checks a save against the text it is written into, not the text it was asked for on', async () => {
    // A chapter that ends with a newline, as files on disk do: adding a section after "Two" then leaves the text of "Two" as it was.
    setFiles([file('01-one.md', `${ONE}\n`), file('02-other.md', OTHER)]);
    const chapter = getState().spec.chapterByKey.get('01-one')!;
    const base = sectionSource(chapter, chapter.sections[1]);

    const held = setStatus('01-one#one', 'ready');
    // Queued behind the held write: a new section after the last one.
    const adding = addSection('01-one#two', false);
    // Asked for while "Two" is still the last section, so its unclosed fence has nothing after it to swallow yet.
    const saving = saveSectionSource('01-one#two', base, `${base}\n\`\`\`\nunclosed\n`);

    await settle();
    pending[0].resolve();
    await held;
    await settle();
    pending[1].resolve();
    await adding;
    await settle();
    // Were the save let through it would be writing now; answer it so the test ends either way.
    pending[2]?.resolve();

    expect(await saving).toBe(false);
    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(getState().spec.chapterByKey.get('01-one')?.sections.map((section) => section.title)).toEqual(['One', 'Two', 'New section']);
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/would swallow the sections after it/);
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
