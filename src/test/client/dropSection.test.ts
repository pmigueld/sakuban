import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpecFileData } from '../../core';
import { hashText } from '../../core';

// Keep the real ApiError and the rest of the client; the write answers as the server would.
vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { dropSection } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ONE = ['# One', '', 'First.', '', '## Two', '', 'Second.', '', '# Three', '', 'Third.', ''].join('\n');
const OTHER = ['# Other', '', 'Elsewhere.', ''].join('\n');

/** Each section of a chapter as `id:level<parent`. */
const shape = (key: string) =>
  getState().spec.chapterByKey.get(key)!.sections.map((s) => `${s.id}:${s.level}<${s.parentId ?? ''}`);

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('01-one.md', ONE), file('02-other.md', OTHER)]);
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(api.writeFile).mockImplementation(async (body) => ({
    file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
  }));
});

describe('dropping a section', () => {
  it('moves it into another section as its last subsection, and keeps it selected', async () => {
    expect(await dropSection('01-one#three', '01-one#one', 'child')).toBe(true);
    expect(shape('01-one')).toEqual(['one:1<', 'two:2<one', 'three:2<one']);
    expect(getState().selectedRef).toBe('01-one#three');
    expect(api.writeFile).toHaveBeenCalledTimes(1);
  });

  it('writes against the hash of the text it was applied to', async () => {
    await dropSection('01-one#two', '01-one#three', 'after');
    expect(vi.mocked(api.writeFile).mock.calls[0][0].baseHash).toBe(hashText(ONE));
  });

  it('does nothing, and says why, when the move is refused', async () => {
    expect(await dropSection('01-one#one', '01-one#two', 'child')).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().notices.map((n) => n.text)).toEqual(['A section cannot go inside itself.']);
  });

  it('does nothing, quietly, when the section would stay where it is', async () => {
    expect(await dropSection('01-one#two', '01-one#one', 'child')).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().notices).toEqual([]);
  });

  it('does not move a section into another chapter', async () => {
    expect(await dropSection('01-one#three', '02-other#other', 'child')).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
  });
});
