import { afterEach, describe, expect, it, vi } from 'bun:test';
import { restoreStorageSpies, spyOnStorage } from './mocks';

afterEach(() => {
  vi.restoreAllMocks();
  restoreStorageSpies();
  localStorage.clear();
});

describe('spying on a storage', () => {
  it('gives the storage its own method back when the spy is put back with mockRestore', () => {
    localStorage.setItem('key', 'stored');
    const getItem = spyOnStorage(localStorage, 'getItem');
    getItem.mockImplementation(() => 'faked');
    expect(localStorage.getItem('key')).toBe('faked');

    getItem.mockRestore();
    expect(localStorage.getItem('key')).toBe('stored');
  });

  it('gives the storage its own methods back when vi.restoreAllMocks runs', () => {
    localStorage.setItem('key', 'stored');
    spyOnStorage(localStorage, 'getItem').mockImplementation(() => null);
    expect(localStorage.getItem('key')).toBeNull();

    vi.restoreAllMocks();
    expect(localStorage.getItem('key')).toBe('stored');
  });

  it('gives every spied method back with restoreStorageSpies, after the calls were recorded', () => {
    const getItem = spyOnStorage(localStorage, 'getItem');
    const setItem = spyOnStorage(localStorage, 'setItem');
    localStorage.setItem('key', 'value');
    expect(localStorage.getItem('key')).toBe('value');
    expect(setItem.mock.calls).toEqual([['key', 'value']]);
    expect(getItem.mock.calls).toEqual([['key']]);

    restoreStorageSpies();
    localStorage.setItem('again', 'kept');
    expect(localStorage.getItem('again')).toBe('kept');
    expect(setItem.mock.calls).toHaveLength(1);
  });

  it('calls the original method with the storage as its receiver', () => {
    const entries = new Map([['key', 'value']]);
    const storage = {
      entries,
      getItem(this: { entries: Map<string, string> }, key: string) {
        return this.entries.get(key) ?? null;
      },
    };
    const getItem = spyOnStorage(storage as unknown as Storage, 'getItem');

    expect(storage.getItem('key')).toBe('value');
    expect(getItem.mock.calls).toEqual([['key']]);

    storage.entries.set('key', 'changed');
    expect(storage.getItem('key')).toBe('changed');
  });
});
