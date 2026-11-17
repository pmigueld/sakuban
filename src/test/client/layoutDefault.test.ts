import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** The store reads the saved layout once, when it is first imported, so each case loads it fresh. */
async function loadInitialLayout(): Promise<string> {
  vi.resetModules();
  const { initialState } = await import('../../store/store');
  return initialState.layout;
}

describe('the starting layout', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });
    expect(await loadInitialLayout()).toBe('columns');
  });
});
