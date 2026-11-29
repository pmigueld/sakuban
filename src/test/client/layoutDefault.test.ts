import { describe, it, expect, beforeEach, afterEach, vi } from 'bun:test';
import type * as Store from '../../store/store';
import { restoreStorageSpies, spyOnStorage } from '../mocks';

let generation = 0;

async function loadInitialLayout(): Promise<string> {
  generation += 1;
  const { initialState } = (await import(`../../store/store?fresh=${generation}`)) as typeof Store;
  return initialState.layout;
}

describe('the starting layout', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreStorageSpies();
    localStorage.clear();
  });

  it('is the columns view when nothing is stored', async () => {
    expect(await loadInitialLayout()).toBe('columns');
  });

  it('is kept as the page when the reader saved the page', async () => {
    localStorage.setItem('sakuban_layout', 'page');
    expect(await loadInitialLayout()).toBe('page');
  });

  it('is the columns view for a saved columns layout or an unknown value', async () => {
    localStorage.setItem('sakuban_layout', 'columns');
    expect(await loadInitialLayout()).toBe('columns');

    localStorage.setItem('sakuban_layout', 'grid');
    expect(await loadInitialLayout()).toBe('columns');
  });

  it('is the columns view when storage throws', async () => {
    localStorage.setItem('sakuban_layout', 'page');
    spyOnStorage(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });
    expect(await loadInitialLayout()).toBe('columns');
  });
});
