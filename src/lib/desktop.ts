import { SpecBackend } from './documentSync';

/**
 * Bridge to the Tauri desktop shell (src-tauri). Every function here is safe to import in a
 * plain browser; Tauri modules are loaded lazily and only when running inside the app.
 */

const LAST_FILE_KEY = 'sakuban_last_spec_file';

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** A spec Markdown file on the local disk, shared with agents using the CLI / MCP server. */
export class TauriFileBackend implements SpecBackend {
  readonly kind = 'file' as const;

  constructor(readonly path: string) {}

  get label(): string {
    return this.path;
  }

  read(): Promise<string | null> {
    return invoke<string | null>('read_spec', { path: this.path });
  }

  write(text: string): Promise<void> {
    return invoke('write_spec', { path: this.path, text });
  }

  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    await invoke('lock_spec', { path: this.path });
    try {
      return await fn();
    } finally {
      await invoke('unlock_spec', { path: this.path });
    }
  }

  watch(onChange: () => void): () => void {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const stop = await listen<string>('spec-changed', (event) => {
        if (event.payload !== this.path) return;
        // Editors and agents often write in bursts; react once things settle.
        clearTimeout(timer);
        timer = setTimeout(onChange, 150);
      });
      if (disposed) stop();
      else unlisten = stop;
      await invoke('watch_spec', { path: this.path });
    })().catch((e) => console.warn('File watching unavailable:', e));
    return () => {
      disposed = true;
      clearTimeout(timer);
      unlisten?.();
      invoke('unwatch_spec').catch(() => {});
    };
  }
}

const MD_FILTERS = [{ name: 'Markdown spec', extensions: ['md', 'markdown'] }];

/** Shows the native open dialog. Returns null when cancelled. */
export async function pickExistingSpecFile(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: false, directory: false, filters: MD_FILTERS, title: 'Open spec' });
  return typeof picked === 'string' ? picked : null;
}

/** Shows the native save dialog for a new spec file. Returns null when cancelled. */
export async function pickNewSpecFile(suggestedName: string): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const picked = await save({ filters: MD_FILTERS, defaultPath: suggestedName, title: 'Save spec as' });
  if (!picked) return null;
  return /\.(md|markdown)$/i.test(picked) ? picked : `${picked}.md`;
}

export function rememberSpecFile(path: string | null) {
  if (path) {
    localStorage.setItem(LAST_FILE_KEY, path);
    addRecentSpecFile(path);
  } else {
    localStorage.removeItem(LAST_FILE_KEY);
  }
}

/**
 * The spec to open at startup: one passed on the command line (or $SAKUBAN_SPEC),
 * otherwise the file opened last time.
 */
export async function reopenLastFileBackend(): Promise<TauriFileBackend | null> {
  const requested = await invoke<string | null>('initial_spec_path').catch(() => null);
  if (requested) {
    const backend = new TauriFileBackend(requested);
    // A requested file that does not exist yet is created from the sample on first save.
    rememberSpecFile(requested);
    return backend;
  }
  const path = localStorage.getItem(LAST_FILE_KEY);
  if (!path) return null;
  const backend = new TauriFileBackend(path);
  // Forget files that were moved or deleted since the last run.
  if ((await backend.read()) === null) {
    rememberSpecFile(null);
    return null;
  }
  return backend;
}

// ---------------------------------------------------------------------------
// Workspace folders
// ---------------------------------------------------------------------------

const WORKSPACE_KEY = 'sakuban_workspace_folder';
const RECENT_FILES_KEY = 'sakuban_recent_spec_files';

export interface WorkspaceEntry {
  path: string;
  name: string;
  isDir: boolean;
  children: WorkspaceEntry[];
}

export function getWorkspaceFolder(): string | null {
  return localStorage.getItem(WORKSPACE_KEY);
}

export function setWorkspaceFolder(path: string | null) {
  if (path) localStorage.setItem(WORKSPACE_KEY, path);
  else localStorage.removeItem(WORKSPACE_KEY);
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, title: 'Open folder' });
  return typeof picked === 'string' ? picked : null;
}

export const workspaceFs = {
  list: (root: string) => invoke<WorkspaceEntry[]>('list_workspace', { root }),
  createSpec: (root: string, path: string, text: string) => invoke('create_spec_file', { root, path, text }),
  createFolder: (root: string, path: string) => invoke('create_folder', { root, path }),
  rename: (root: string, from: string, to: string) => invoke('rename_path', { root, from, to }),
  trash: (root: string, path: string) => invoke('trash_path', { root, path }),
  reveal: (path: string) => invoke('reveal_path', { path }),
};

/** Calls `onChange` (debounced) when spec files or folders change under `root`. */
export function watchWorkspace(root: string, onChange: () => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    const stop = await listen<string>('workspace-changed', (event) => {
      if (event.payload !== root) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 250);
    });
    if (disposed) stop();
    else unlisten = stop;
    await invoke('watch_workspace', { root });
  })().catch((e) => console.warn('Folder watching unavailable:', e));
  return () => {
    disposed = true;
    clearTimeout(timer);
    unlisten?.();
    invoke('unwatch_workspace').catch(() => {});
  };
}

export function getRecentSpecFiles(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_FILES_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function addRecentSpecFile(path: string) {
  const recent = [path, ...getRecentSpecFiles().filter((p) => p !== path)].slice(0, 8);
  localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(recent));
}

/** Drops a path (or everything under a folder path) from the recent-files list. */
export function removeRecentSpecFiles(path: string) {
  const keep = getRecentSpecFiles().filter((p) => p !== path && !p.startsWith(path + '/'));
  localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(keep));
}

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`;
}

export function parentDir(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, '') || path;
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
