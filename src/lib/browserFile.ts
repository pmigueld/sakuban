import { SpecBackend } from './documentSync';

/**
 * Spec files on disk from the web build, through the File System Access API (Chromium browsers).
 * The browser can't take the CLI's lock file, so this backend relies on the app's three-way
 * merge: it polls the file and merges whatever another program wrote.
 *
 * The last opened handle is kept in IndexedDB so the file can be reopened after a reload
 * (the browser asks for permission again when needed).
 */

type Handle = FileSystemFileHandle & {
  queryPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
};

interface PickerWindow {
  showOpenFilePicker?: (opts: unknown) => Promise<Handle[]>;
  showSaveFilePicker?: (opts: unknown) => Promise<Handle>;
}

const TYPES = [{ description: 'Markdown spec', accept: { 'text/markdown': ['.md', '.markdown'] } }];
const POLL_MS = 2000;

export function supportsFileAccess(): boolean {
  const w = window as unknown as PickerWindow;
  return typeof w.showOpenFilePicker === 'function' && typeof w.showSaveFilePicker === 'function';
}

export class BrowserFileBackend implements SpecBackend {
  readonly kind = 'handle' as const;
  private lastModified = 0;

  constructor(readonly handle: Handle) {}

  get label() {
    return `${this.handle.name} (opened in the browser)`;
  }

  async ensurePermission(): Promise<boolean> {
    if (!this.handle.queryPermission) return true;
    if ((await this.handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    return (await this.handle.requestPermission?.({ mode: 'readwrite' })) === 'granted';
  }

  async read(): Promise<string | null> {
    try {
      const file = await this.handle.getFile();
      this.lastModified = file.lastModified;
      return await file.text();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return null;
      throw e;
    }
  }

  async write(text: string): Promise<void> {
    const writable = await this.handle.createWritable();
    await writable.write(text);
    await writable.close();
    this.lastModified = (await this.handle.getFile()).lastModified;
  }

  watch(onChange: () => void): () => void {
    const timer = setInterval(async () => {
      try {
        const modified = (await this.handle.getFile()).lastModified;
        if (modified !== this.lastModified) {
          this.lastModified = modified;
          onChange();
        }
      } catch {
        /* the file may be mid-write or gone; try again next tick */
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }
}

export async function pickSpecFileHandle(): Promise<BrowserFileBackend | null> {
  try {
    const [handle] = (await (window as unknown as PickerWindow).showOpenFilePicker!({ types: TYPES, multiple: false })) ?? [];
    return handle ? new BrowserFileBackend(handle) : null;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null;
    throw e;
  }
}

export async function pickNewSpecFileHandle(suggestedName: string): Promise<BrowserFileBackend | null> {
  try {
    const handle = await (window as unknown as PickerWindow).showSaveFilePicker!({ types: TYPES, suggestedName });
    return new BrowserFileBackend(handle);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null;
    throw e;
  }
}

// --- Remembering the last handle -------------------------------------------------------

const DB = 'sakuban';
const STORE = 'handles';
const KEY = 'last-spec';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function rememberHandle(handle: Handle | null): Promise<void> {
  try {
    const d = await db();
    const tx = d.transaction(STORE, 'readwrite');
    if (handle) tx.objectStore(STORE).put(handle, KEY);
    else tx.objectStore(STORE).delete(KEY);
  } catch {
    /* IndexedDB unavailable: nothing to remember */
  }
}

/** The last opened file, if the browser still grants access without asking. */
export async function reopenLastHandle(): Promise<BrowserFileBackend | null> {
  if (!supportsFileAccess()) return null;
  try {
    const d = await db();
    const handle = await new Promise<Handle | undefined>((resolve, reject) => {
      const req = d.transaction(STORE).objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!handle) return null;
    const state = await handle.queryPermission?.({ mode: 'readwrite' });
    return state === 'granted' || state === undefined ? new BrowserFileBackend(handle) : null;
  } catch {
    return null;
  }
}
