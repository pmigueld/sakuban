import { Channel, invoke } from '@tauri-apps/api/core';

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
  workspace: DesktopWorkspace | null;
  recent: RecentFolder[];
  error: string | null;
  note: string | null;
  session: number;
}

type StreamMessage = { kind: 'status'; connected: boolean } | { kind: 'event'; data: string };

let nextStream = 0;
let session: number | null = null;
let asked: Promise<DesktopState> | null = null;

export const desktop = {
  state(): Promise<DesktopState> {
    asked ??= invoke<DesktopState>('desktop_state').then(
      (state) => {
        session = state.session;
        return state;
      },
      (error: unknown) => {
        asked = null;
        throw error;
      }
    );
    return asked;
  },

  openFolder: () => invoke<boolean>('open_folder'),

  openRecent: (index: number) => invoke<void>('open_recent', { session, index }),

  openExternal: (url: string) => invoke<void>('open_external', { url }),

  request: (method: string, path: string, body: string | null) =>
    invoke<{ status: number; body: string }>('api_request', { session, method, path, body }),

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
