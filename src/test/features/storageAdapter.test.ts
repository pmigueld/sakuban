import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LocalStorageAdapter, createDefaultStorageAdapter } from '../../lib/storageAdapter';
import { DocumentState } from '../../types';

describe('Storage Adapter Features', () => {
  let adapter: LocalStorageAdapter;

  beforeEach(() => {
    localStorage.clear();
    adapter = new LocalStorageAdapter();
  });

  it('loads sample document when localStorage is empty', async () => {
    const doc = await adapter.loadDocument();
    expect(doc).not.toBeNull();
    expect(doc?.title).toBeDefined();
    expect(doc?.cards).toBeDefined();
    expect(Object.keys(doc?.cards || {}).length).toBeGreaterThan(0);
  });

  it('saves and reloads document state from localStorage', async () => {
    const customDoc: DocumentState = {
      title: 'Persistent Outliner Doc',
      mode: 'plain',
      cards: {
        c1: {
          id: 'c1',
          title: 'Stored Card',
          body: 'Stored content',
          status: 'ready',
          parentId: null,
          order: 0,
          links: [],
        },
      },
    };

    await adapter.saveDocument(customDoc);
    const loadedDoc = await adapter.loadDocument();

    expect(loadedDoc).not.toBeNull();
    expect(loadedDoc?.title).toBe('Persistent Outliner Doc');
    expect(loadedDoc?.cards['c1'].title).toBe('Stored Card');
  });

  it('falls back to sample document if stored JSON is corrupted', async () => {
    localStorage.setItem('sakuban_document_v1', 'invalid-json{{{');
    const doc = await adapter.loadDocument();

    expect(doc).not.toBeNull();
    expect(doc?.title).toBeDefined();
    expect(Object.keys(doc?.cards || {}).length).toBeGreaterThan(0);
  });

  it('exports markdown by triggering DOM download click', async () => {
    const createObjectURLMock = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURLMock = vi.fn();
    window.URL.createObjectURL = createObjectURLMock;
    window.URL.revokeObjectURL = revokeObjectURLMock;

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await adapter.exportMarkdown('test-spec.md', '# Test Markdown Content');

    expect(createObjectURLMock).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-url');

    clickSpy.mockRestore();
  });

  it('factory createDefaultStorageAdapter returns functional StorageAdapter', () => {
    const defaultAdapter = createDefaultStorageAdapter();
    expect(defaultAdapter).toBeDefined();
    expect(typeof defaultAdapter.loadDocument).toBe('function');
    expect(typeof defaultAdapter.saveDocument).toBe('function');
    expect(typeof defaultAdapter.exportMarkdown).toBe('function');
  });
});
