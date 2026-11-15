/**
 * The desktop app's side of the interface.
 *
 * In the desktop app there is no server to fetch from: the page asks the shell, and the shell
 * forwards Sakuban's own API requests to a helper process only it can reach. Everything the page
 * may ask the shell for is in this file, and each call is one the shell has to have granted.
 */
import { Channel, invoke } from '@tauri-apps/api/core';

/** True when this page is running inside the desktop app. */
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface DesktopWorkspace {
  name: string;
  root: string;
}

export interface RecentFolder {
  name: string;
  path: string;
}

export interface DesktopState {
  /** The open workspace, or null when the app is showing its welcome page. */
  workspace: DesktopWorkspace | null;
  recent: RecentFolder[];
  /** Why the last attempt to open a folder failed, if it did. */
  error: string | null;
  /** Something to tell the author about what was opened, such as that it is not the folder they chose. */
  note: string | null;
  /**
   * Names what was open when this page loaded. It goes back with every request, so that a request
   * made while another folder is being opened is refused and never lands in that folder.
   */
  session: number;
}

type StreamMessage = { kind: 'status'; connected: boolean } | { kind: 'event'; data: string };

let nextStream = 0;
/** The session this page belongs to, known once `state` has answered. It is set once and never changed. */
let session: number | null = null;
let asked: Promise<DesktopState> | null = null;

export const desktop = {
  /**
   * What is open. Resolves once the app has finished opening its first workspace, if it has one.
   *
   * The shell is asked once in the life of a page, and every later call gets that same answer. A
   * page belongs to what was open when it loaded; the shell loads a new page whenever that changes.
   * Asking again must never move this page's requests over to another workspace.
   */
  state(): Promise<DesktopState> {
    asked ??= invoke<DesktopState>('desktop_state').then(
      (state) => {
        session = state.session;
        return state;
      },
      (error: unknown) => {
        asked = null; // nothing was learned, so the next call may try again
        throw error;
      }
    );
    return asked;
  },

  /** Shows the folder chooser. The page cannot name a folder itself. Resolves true when one was opened. */
  openFolder: () => invoke<boolean>('open_folder'),

  /** Opens a recently opened folder, by its place in the list from `state`. */
  openRecent: (index: number) => invoke<void>('open_recent', { session, index }),

  /** Opens a web link in the author's own browser. The window itself never leaves the interface. */
  openExternal: (url: string) => invoke<void>('open_external', { url }),

  /** One Sakuban API request, forwarded by the shell. Rejects when the helper cannot be reached. */
  request: (method: string, path: string, body: string | null) =>
    invoke<{ status: number; body: string }>('api_request', { session, method, path, body }),

  /** Follows the server's event stream. The shell reconnects by itself and reports each change. */
  subscribe(onData: (data: string) => void, onStatus: (connected: boolean) => void): () => void {
    const id = `s${++nextStream}`;
    const channel = new Channel<StreamMessage>();
    let open = true;
    channel.onmessage = (message) => {
      if (!open) return;
      if (message.kind === 'status') onStatus(message.connected);
      else onData(message.data);
    };
    invoke('subscribe_events', { session, id, channel }).catch(() => {
      if (open) onStatus(false);
    });
    return () => {
      open = false;
      void invoke('unsubscribe_events', { id }).catch(() => undefined);
    };
  },
};
