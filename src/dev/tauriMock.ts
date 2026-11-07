/**
 * Development-only stand-in for the Tauri runtime, enabled by opening the dev server with
 * `?mock-tauri`. It implements the app's Rust commands against an in-memory file system so the
 * desktop-only UI (files, folders, dialogs) can be built and checked in a normal browser.
 * Never bundled in production builds (imported behind `import.meta.env.DEV`).
 */
import { newSpecMarkdown } from '../lib/templates';
import { SAMPLE_MARKDOWN } from '../lib/sampleDocument';

type Handler = (args: Record<string, any>) => unknown;

const ROOT = '/Users/demo/projects/acme';

export function installTauriMock() {
  const files = new Map<string, string>([
    [`${ROOT}/SPEC.md`, SAMPLE_MARKDOWN],
    [`${ROOT}/docs/api/API.md`, newSpecMarkdown('API design')],
    [`${ROOT}/docs/onboarding.md`, newSpecMarkdown('Onboarding')],
    [`${ROOT}/research/competitors.md`, newSpecMarkdown('Competitor research')],
  ]);
  const dirs = new Set([ROOT, `${ROOT}/docs`, `${ROOT}/docs/api`, `${ROOT}/research`, `${ROOT}/src`]);
  const callbacks = new Map<number, (payload: unknown) => void>();
  const listeners = new Map<string, number[]>();
  let nextId = 1;

  const emit = (event: string, payload: unknown) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
  };
  const changed = (path: string) => {
    emit('spec-changed', path);
    emit('workspace-changed', ROOT);
  };
  const parent = (p: string) => p.replace(/\/[^/]+$/, '');
  const name = (p: string) => p.split('/').pop()!;
  const inRoot = (root: string, p: string) => {
    if (!(p === root || p.startsWith(root + '/'))) throw new Error(`${p} is outside the workspace folder`);
  };

  const list = (dir: string): unknown[] => {
    const entries: any[] = [];
    for (const d of dirs) {
      if (parent(d) === dir && d !== dir) {
        const children = list(d);
        if (children.length) entries.push({ path: d, name: name(d), isDir: true, children });
      }
    }
    for (const f of files.keys()) {
      if (parent(f) === dir) entries.push({ path: f, name: name(f), isDir: false, children: [] });
    }
    return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  };

  const handlers: Record<string, Handler> = {
    initial_spec_path: () => null,
    read_spec: ({ path }) => files.get(path) ?? null,
    write_spec: ({ path, text }) => {
      files.set(path, text);
      dirs.add(parent(path));
    },
    lock_spec: () => null,
    unlock_spec: () => null,
    watch_spec: () => null,
    unwatch_spec: () => null,
    watch_workspace: () => null,
    unwatch_workspace: () => null,
    list_workspace: ({ root }) => list(root),
    create_spec_file: ({ root, path, text }) => {
      inRoot(root, path);
      if (files.has(path)) throw new Error(`${path} already exists`);
      files.set(path, text);
      changed(path);
    },
    create_folder: ({ root, path }) => {
      inRoot(root, path);
      if (dirs.has(path)) throw new Error(`${path} already exists`);
      dirs.add(path);
      changed(path);
    },
    rename_path: ({ root, from, to }) => {
      inRoot(root, from);
      inRoot(root, to);
      if (files.has(to) || dirs.has(to)) throw new Error(`${to} already exists`);
      for (const [p, text] of [...files]) {
        if (p === from || p.startsWith(from + '/')) {
          files.delete(p);
          files.set(to + p.slice(from.length), text);
        }
      }
      for (const d of [...dirs]) {
        if (d === from || d.startsWith(from + '/')) {
          dirs.delete(d);
          dirs.add(to + d.slice(from.length));
        }
      }
      changed(to);
    },
    trash_path: ({ root, path }) => {
      inRoot(root, path);
      for (const p of [...files.keys()]) if (p === path || p.startsWith(path + '/')) files.delete(p);
      for (const d of [...dirs]) if (d === path || d.startsWith(path + '/')) dirs.delete(d);
      changed(path);
    },
    reveal_path: ({ path }) => console.info('[tauri-mock] reveal', path),
    'plugin:dialog|open': ({ options }) => (options?.directory ? ROOT : `${ROOT}/SPEC.md`),
    'plugin:dialog|save': () => `${ROOT}/untitled-${nextId++}.md`,
    'plugin:event|listen': ({ event, handler }) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return handler;
    },
    'plugin:event|unlisten': ({ event, eventId }) => {
      listeners.set(event, (listeners.get(event) ?? []).filter((id) => id !== eventId));
    },
  };

  const w = window as any;
  w.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: Record<string, any> = {}) => {
      const handler = handlers[cmd];
      if (!handler) throw new Error(`[tauri-mock] unhandled command ${cmd}`);
      return handler(args);
    },
    transformCallback: (cb: (payload: unknown) => void) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event: string, id: number) =>
      listeners.set(event, (listeners.get(event) ?? []).filter((x) => x !== id)),
  };
  console.info('[tauri-mock] installed with workspace', ROOT);
}
