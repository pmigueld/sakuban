import { useCallback, useEffect, useState } from 'react';
import {
  WorkspaceEntry,
  baseName,
  getRecentSpecFiles,
  getWorkspaceFolder,
  isDesktop,
  joinPath,
  parentDir,
  pickWorkspaceFolder,
  removeRecentSpecFiles,
  setWorkspaceFolder,
  watchWorkspace,
  workspaceFs,
} from '../../lib/desktop';
import { newSpecMarkdown } from '../../lib/templates';

export interface WorkspaceApi {
  available: boolean;
  root: string | null;
  tree: WorkspaceEntry[];
  recent: string[];
  loading: boolean;
  error: string | null;
  openFolder: () => Promise<void>;
  closeFolder: () => void;
  refresh: () => Promise<void>;
  /** Re-reads the recent-files list (after opening or failing to open a file). */
  refreshRecent: () => void;
  /** Creates a spec from the template in `dir` and returns its path. */
  createSpec: (dir: string, name: string) => Promise<string>;
  createFolder: (dir: string, name: string) => Promise<string>;
  rename: (path: string, newName: string) => Promise<string>;
  trash: (path: string) => Promise<void>;
  reveal: (path: string) => Promise<void>;
}

function withMdExtension(name: string): string {
  const trimmed = name.trim();
  return /\.(md|markdown)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
}

function validName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || /[\\/:*?"<>|]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error(`"${name}" is not a valid name.`);
  }
  return trimmed;
}

/** Folder browsing and file management for the desktop app (inert in the browser). */
export function useWorkspace(onError: (message: string) => void): WorkspaceApi {
  const available = isDesktop();
  const [root, setRoot] = useState<string | null>(() => (available ? getWorkspaceFolder() : null));
  const [tree, setTree] = useState<WorkspaceEntry[]>([]);
  const [recent, setRecent] = useState<string[]>(() => (available ? getRecentSpecFiles() : []));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRecent(getRecentSpecFiles());
    if (!root) {
      setTree([]);
      return;
    }
    setLoading(true);
    try {
      setTree(await workspaceFs.list(root));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTree([]);
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    refresh();
    if (!root) return;
    return watchWorkspace(root, refresh);
  }, [root, refresh]);

  const refreshRecent = useCallback(() => setRecent(getRecentSpecFiles()), []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        const result = await fn();
        await refresh();
        return result;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        onError(message);
        throw e;
      }
    },
    [refresh, onError]
  );

  const requireRoot = () => {
    if (!root) throw new Error('Open a folder first.');
    return root;
  };

  return {
    available,
    root,
    tree,
    recent,
    loading,
    error,
    openFolder: async () => {
      const picked = await pickWorkspaceFolder();
      if (!picked) return;
      setWorkspaceFolder(picked);
      setRoot(picked);
    },
    closeFolder: () => {
      setWorkspaceFolder(null);
      setRoot(null);
    },
    refresh,
    refreshRecent,
    createSpec: (dir, name) =>
      run(async () => {
        const fileName = withMdExtension(validName(name));
        const path = joinPath(dir, fileName);
        const title = fileName.replace(/\.(md|markdown)$/i, '').replace(/[-_]+/g, ' ');
        await workspaceFs.createSpec(requireRoot(), path, newSpecMarkdown(title));
        return path;
      }),
    createFolder: (dir, name) =>
      run(async () => {
        const path = joinPath(dir, validName(name));
        await workspaceFs.createFolder(requireRoot(), path);
        return path;
      }),
    rename: (path, newName) =>
      run(async () => {
        const isFile = /\.(md|markdown)$/i.test(baseName(path));
        const target = joinPath(parentDir(path), isFile ? withMdExtension(validName(newName)) : validName(newName));
        await workspaceFs.rename(requireRoot(), path, target);
        removeRecentSpecFiles(path);
        return target;
      }),
    trash: (path) =>
      run(async () => {
        await workspaceFs.trash(requireRoot(), path);
        removeRecentSpecFiles(path);
      }),
    reveal: (path) => run(() => workspaceFs.reveal(path).then(() => undefined)),
  };
}
