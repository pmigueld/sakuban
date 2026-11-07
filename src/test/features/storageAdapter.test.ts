import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BrowserBackend, BROWSER_STORAGE_KEY, downloadMarkdown } from '../../lib/storageAdapter';
import { DocumentState } from '../../types';

const legacyDoc: DocumentState = {
  title: 'Persistent Outliner Doc',
  mode: 'plain',
  cards: {
    c1: { id: 'c1', title: 'Stored Card', body: 'Stored content', status: 'ready', parentId: null, order: 0, links: [] },
  },
};

describe('Browser storage backend', () => {
  let backend: BrowserBackend;

  beforeEach(() => {
    localStorage.clear();
    backend = new BrowserBackend();
  });

  it('returns null when nothing is stored', async () => {
    expect(await backend.read()).toBeNull();
  });

  it('writes and reads Markdown text', async () => {
    await backend.write('# Hello <!-- card:id="hello" status="draft" -->\n');
    expect(await backend.read()).toContain('card:id="hello"');
    expect(localStorage.getItem(BROWSER_STORAGE_KEY)).toContain('# Hello');
  });

  it('migrates the legacy v1 JSON document to Markdown', async () => {
    localStorage.setItem('sakuban_document_v1', JSON.stringify(legacyDoc));
    const text = await backend.read();
    expect(text).toContain('title: "Persistent Outliner Doc"');
    expect(text).toContain('# Stored Card <!-- card:id="c1" status="ready" -->');
    expect(localStorage.getItem(BROWSER_STORAGE_KEY)).toBe(text);
  });

  it('ignores corrupted legacy JSON', async () => {
    localStorage.setItem('sakuban_document_v1', 'invalid-json{{{');
    expect(await backend.read()).toBeNull();
  });

  it('notifies watchers when another tab changes the stored spec', () => {
    const onChange = vi.fn();
    const stop = backend.watch(onChange);
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    window.dispatchEvent(new StorageEvent('storage', { key: BROWSER_STORAGE_KEY }));
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new StorageEvent('storage', { key: BROWSER_STORAGE_KEY }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('downloads markdown by triggering a DOM click', async () => {
    const createObjectURLMock = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURLMock = vi.fn();
    window.URL.createObjectURL = createObjectURLMock;
    window.URL.revokeObjectURL = revokeObjectURLMock;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await downloadMarkdown('test-spec.md', '# Test Markdown Content');

    expect(createObjectURLMock).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-url');
    clickSpy.mockRestore();
  });
});
