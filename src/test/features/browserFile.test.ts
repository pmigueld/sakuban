import { describe, it, expect, vi } from 'vitest';
import { BrowserFileBackend } from '../../lib/browserFile';
import { DocumentSync } from '../../lib/documentSync';
import { markdownToTree, treeToMarkdown } from '../../lib/markdownEngine';

/** In-memory stand-in for a FileSystemFileHandle. */
function fakeHandle(initial: string) {
  const state = { text: initial, modified: 1 };
  const handle = {
    name: 'SPEC.md',
    async getFile() {
      return { lastModified: state.modified, text: async () => state.text };
    },
    async createWritable() {
      let next = '';
      return {
        write: async (t: string) => void (next = t),
        close: async () => {
          state.text = next;
          state.modified++;
        },
      };
    },
    queryPermission: async () => 'granted',
  };
  return { handle: handle as unknown as FileSystemFileHandle, state };
}

const SPEC = '---\ntitle: "Web"\n---\n\n# One <!-- card:id="one" status="draft" -->\nBody\n';

describe('BrowserFileBackend', () => {
  it('reads and writes the file in place', async () => {
    const { handle, state } = fakeHandle(SPEC);
    const backend = new BrowserFileBackend(handle);
    expect(backend.kind).toBe('handle');
    expect(backend.label).toBe('SPEC.md (opened in the browser)');
    expect(await backend.ensurePermission()).toBe(true);
    expect(await backend.read()).toBe(SPEC);
    await backend.write('changed');
    expect(state.text).toBe('changed');
  });

  it('notices edits made by other programs and merges them with local edits', async () => {
    vi.useFakeTimers();
    const { handle, state } = fakeHandle(SPEC);
    const sync = new DocumentSync(new BrowserFileBackend(handle));
    const loaded = (await sync.load())!.doc;
    const onChange = vi.fn();
    const stop = sync.subscribe(onChange);

    // An agent edits the file on disk...
    const theirs = markdownToTree(SPEC);
    theirs.cards.one = { ...theirs.cards.one, status: 'ready' };
    state.text = treeToMarkdown(theirs);
    state.modified = 99;
    await vi.advanceTimersByTimeAsync(2100);
    expect(onChange).toHaveBeenCalledTimes(1);

    // ...while the app changed the title locally: both survive.
    const mine = { ...loaded, cards: { ...loaded.cards, one: { ...loaded.cards.one, title: 'Uno' } } };
    const result = await sync.save(mine);
    expect(result?.doc.cards.one).toMatchObject({ title: 'Uno', status: 'ready' });
    stop();
    vi.useRealTimers();
  });
});
