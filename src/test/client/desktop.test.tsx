import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, mock, vi } from 'bun:test';
import { stubGlobal, unstubAllGlobals } from '../mocks';

const shell = ({
  invoke: vi.fn(),
  channels: [] as Array<{ onmessage: (message: unknown) => void }>,
});

mock.module('@tauri-apps/api/core', () => ({
  invoke: shell.invoke,
  Channel: class {
    onmessage: (message: unknown) => void = () => undefined;
    constructor() {
      shell.channels.push(this);
    }
  },
}));

import * as bridgeModule from '../../desktop/bridge';
import { isDesktop } from '../../desktop/bridge';
import { Markdown } from '../../features/document/Markdown';
import { Welcome } from '../../features/shell/Welcome';

const inShell = () => Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
const inBrowser = () => delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

const stateOf = (session: number) => ({ workspace: { name: 'demo', root: '/work/demo' }, recent: [], error: null, note: null, session });

const realBridge = { ...bridgeModule };

let generation = 0;

async function freshPage() {
  generation += 1;
  const bridge = (await import(`../../desktop/bridge?fresh=${generation}`)) as typeof import('../../desktop/bridge');
  mock.module('../../desktop/bridge', () => bridge);
  const client = (await import(`../../api/client?fresh=${generation}`)) as typeof import('../../api/client');
  return { ...bridge, ...client };
}

function endPage(): void {
  mock.module('../../desktop/bridge', () => realBridge);
}

async function loadedPage(session = 7) {
  const page = await freshPage();
  shell.invoke.mockResolvedValueOnce(stateOf(session));
  await page.desktop.state();
  return page;
}

beforeEach(() => {
  shell.invoke.mockReset();
  shell.channels.length = 0;
  inShell();
});
afterEach(() => {
  inBrowser();
  unstubAllGlobals();
  endPage();
});

describe('the API client in the desktop app', () => {
  it('knows where it is running', () => {
    expect(isDesktop()).toBe(true);
    inBrowser();
    expect(isDesktop()).toBe(false);
  });

  it('asks the shell instead of fetching, naming the session the page was loaded in', async () => {
    const fetchSpy = vi.fn();
    stubGlobal('fetch', fetchSpy);
    const { api } = await loadedPage(7);
    expect(shell.invoke).toHaveBeenLastCalledWith('desktop_state');

    shell.invoke.mockResolvedValue({ status: 200, body: JSON.stringify({ name: 'demo' }) });
    expect<unknown>(await api.workspace()).toEqual({ name: 'demo' });
    expect(shell.invoke).toHaveBeenLastCalledWith('api_request', { session: 7, method: 'GET', path: '/api/workspace', body: null });

    shell.invoke.mockResolvedValue({ status: 200, body: JSON.stringify({ ok: true }) });
    await api.deleteRun('20261114-101500000-abc123');
    expect(shell.invoke).toHaveBeenLastCalledWith('api_request', { session: 7, method: 'DELETE', path: '/api/runs/20261114-101500000-abc123', body: '{}' });

    await api.writeFile({ path: 'a.md', content: '# A', baseHash: null });
    expect(shell.invoke).toHaveBeenLastCalledWith('api_request', {
      session: 7,
      method: 'PUT',
      path: '/api/files',
      body: JSON.stringify({ path: 'a.md', content: '# A', baseHash: null }),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the session it loaded in, however often it asks what is open', async () => {
    const { api, desktop } = await loadedPage(7);

    shell.invoke.mockImplementation(async (command: string) =>
      command === 'desktop_state' ? stateOf(8) : { status: 200, body: JSON.stringify({ file: {} }) }
    );
    await expect(desktop.state()).resolves.toMatchObject({ session: 7 });
    await expect(desktop.state()).resolves.toMatchObject({ session: 7 });
    expect(shell.invoke.mock.calls.filter(([command]) => command === 'desktop_state')).toHaveLength(1);

    await api.writeFile({ path: 'a.md', content: '# A', baseHash: null });
    expect(shell.invoke).toHaveBeenLastCalledWith('api_request', expect.objectContaining({ session: 7, method: 'PUT' }));
    await desktop.openRecent(1);
    expect(shell.invoke).toHaveBeenLastCalledWith('open_recent', { session: 7, index: 1 });
  });

  it('asks once even when two parts of the page ask at the same moment', async () => {
    const { desktop } = await freshPage();
    let answer: (state: unknown) => void = () => undefined;
    shell.invoke.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = desktop.state();
    const second = desktop.state();
    answer(stateOf(3));
    await expect(first).resolves.toMatchObject({ session: 3 });
    await expect(second).resolves.toMatchObject({ session: 3 });
    expect(shell.invoke).toHaveBeenCalledTimes(1);
  });

  it('may ask again after the shell failed to answer', async () => {
    const { desktop } = await freshPage();
    shell.invoke.mockRejectedValueOnce('The desktop app did not answer');
    await expect(desktop.state()).rejects.toBe('The desktop app did not answer');
    shell.invoke.mockResolvedValueOnce(stateOf(4));
    await expect(desktop.state()).resolves.toMatchObject({ session: 4 });
  });

  it('turns the server’s refusals and an unreachable helper into the same errors as in a browser', async () => {
    const { ApiError, api } = await loadedPage();
    shell.invoke.mockResolvedValue({ status: 409, body: JSON.stringify({ error: 'The file changed on disk' }) });
    await expect(api.writeFile({ path: 'a.md', content: '', baseHash: 'x' })).rejects.toMatchObject({ status: 409, message: 'The file changed on disk' });

    shell.invoke.mockRejectedValue('Another folder was opened in the meantime');
    const failure = await api.workspace().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 0, message: 'The Sakuban server is not reachable' });
  });

  it('follows the event stream through a channel and closes it by id', async () => {
    const { subscribeToServer } = await loadedPage(7);
    shell.invoke.mockReset();
    shell.invoke.mockResolvedValue(undefined);
    const events: unknown[] = [];
    const statuses: boolean[] = [];
    const stop = subscribeToServer(
      (event) => events.push(event),
      (connected) => statuses.push(connected)
    );

    const [command, args] = shell.invoke.mock.calls[0] as [string, { session: number; id: string; channel: unknown }];
    expect(command).toBe('subscribe_events');
    expect(args.channel).toBe(shell.channels[0]);
    expect(args.session).toBe(7);

    const send = shell.channels[0].onmessage;
    send({ kind: 'status', connected: true });
    send({ kind: 'event', data: JSON.stringify({ type: 'hello' }) });
    send({ kind: 'event', data: 'not json' });
    send({ kind: 'event', data: JSON.stringify({ type: 'run-removed', id: 'r1' }) });
    send({ kind: 'status', connected: false });
    expect(statuses).toEqual([true, false]);
    expect(events).toEqual([{ type: 'hello' }, { type: 'run-removed', id: 'r1' }]);

    stop();
    expect(shell.invoke).toHaveBeenLastCalledWith('unsubscribe_events', { id: args.id });
    send({ kind: 'event', data: JSON.stringify({ type: 'hello' }) });
    expect(events).toHaveLength(2);
  });

  it('reports a stream the shell refuses to open as not connected', async () => {
    const { subscribeToServer } = await loadedPage();
    shell.invoke.mockRejectedValue('This page already has too many event streams open');
    const statuses: boolean[] = [];
    subscribeToServer(() => undefined, (connected) => statuses.push(connected));
    await waitFor(() => expect(statuses).toEqual([false]));
  });

  it('asks the shell for nothing but Sakuban’s own commands', async () => {
    const { desktop } = await freshPage();
    expect(Object.keys(desktop).sort()).toEqual(['openExternal', 'openFolder', 'openRecent', 'request', 'state', 'subscribe']);
  });
});

describe('the bridge the page uses once the API tests are done', () => {
  it('is the real bridge again, so the static imports send the real session', () => {
    expect(bridgeModule.desktop).toBe(realBridge.desktop);
  });
});

describe('the welcome page', () => {
  it('sends the real bridge’s session, not a page loaded before, when a recent folder is opened', async () => {
    await loadedPage(7);
    endPage();
    shell.invoke.mockResolvedValue(true);
    render(<Welcome state={{ workspace: null, error: null, note: null, session: 1, recent: [{ name: 'beta', path: '/work/beta' }] }} />);
    await userEvent.click(await screen.findByRole('button', { name: /beta/ }));
    expect(shell.invoke).toHaveBeenLastCalledWith('open_recent', { session: null, index: 0 });
  });

  it('offers the folder chooser and the recent folders, and never names a path to the shell', async () => {
    shell.invoke.mockResolvedValue(true);
    render(
      <Welcome
        state={{ workspace: null, error: null, note: null, session: 1, recent: [{ name: 'alpha', path: '/work/alpha' }, { name: 'beta', path: '/work/beta' }] }}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: /open a folder/i }));
    expect(shell.invoke).toHaveBeenLastCalledWith('open_folder');
    await userEvent.click(await screen.findByRole('button', { name: /beta/ }));
    expect(shell.invoke).toHaveBeenLastCalledWith('open_recent', expect.objectContaining({ index: 1 }));
    expect(JSON.stringify(shell.invoke.mock.calls)).not.toContain('/work/');
  });

  it('writes on a sheet laid on the desk, where the page’s inks can be read', () => {
    render(
      <Welcome state={{ workspace: null, error: 'It is gone', note: null, session: 1, recent: [{ name: 'alpha', path: '/work/alpha' }] }} />
    );
    for (const written of [screen.getByRole('heading', { name: 'Sakuban' }), screen.getByRole('alert'), screen.getByRole('button', { name: /alpha/ })]) {
      expect(written.closest('.app-note')).not.toBeNull();
    }
  });

  it('says why a folder could not be opened', async () => {
    render(<Welcome state={{ workspace: null, recent: [], note: null, session: 1, error: '/gone could not be found' }} />);
    expect(screen.getByRole('alert').textContent).toContain('/gone could not be found');

    shell.invoke.mockRejectedValue('That folder is not a folder');
    await userEvent.click(screen.getByRole('button', { name: /open a folder/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('That folder is not a folder');
  });
});

describe('a web link in the document', () => {
  it('is handed to the shell in the desktop app and left to the browser otherwise', async () => {
    shell.invoke.mockResolvedValue(undefined);
    render(<Markdown text="See [the docs](https://example.com/docs)." chapterKey="01-intro" />);
    const link = screen.getByRole('link', { name: 'the docs' });

    await userEvent.click(link);
    expect(shell.invoke).toHaveBeenCalledWith('open_external', { url: 'https://example.com/docs' });

    shell.invoke.mockClear();
    inBrowser();
    link.addEventListener('click', (event) => event.preventDefault());
    await userEvent.click(link);
    expect(shell.invoke).not.toHaveBeenCalled();
  });
});
