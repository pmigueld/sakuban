import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import App from '../../App';
import { openSession } from '../../lib/session';
import { BrowserBackend } from '../../lib/storageAdapter';

async function renderApp() {
  const session = await openSession(new BrowserBackend());
  const utils = render(<App initialSession={session} />);
  await act(async () => {});
  return utils;
}

describe('App shell', () => {
  beforeEach(() => localStorage.clear());

  it('shows the sidebar, a slim top bar, the canvas and a status bar with the living spec', async () => {
    const { container } = await renderApp();
    expect(screen.getByRole('radio', { name: 'Outline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search or run a command/ })).toBeInTheDocument();
    const footer = container.querySelector('footer')!;
    expect(within(footer).getByText('Browser storage')).toBeInTheDocument();
    expect(within(footer).getByText(/done ·/)).toBeInTheDocument();
    // The sample is Sakuban's own spec.
    expect(container.querySelector('#card-node-concurrency')).not.toBeNull();
  });

  it('opens the command palette with ⌘K and finds cards by content', async () => {
    await renderApp();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
    });
    const input = await screen.findByPlaceholderText('Search cards or type a command…');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'stale lock' } });
    });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Concurrency protocol')).toBeInTheDocument();
    expect(within(dialog).getByText(/Show all results/)).toBeInTheDocument();
  });

  it('searches from the sidebar and highlights matches on the canvas', async () => {
    const { container } = await renderApp();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true });
    });
    const box = screen.getByRole('textbox', { name: 'Search cards' });
    await act(async () => {
      fireEvent.change(box, { target: { value: 'keychain' } });
    });
    expect(screen.getByText(/^\d+ cards?$/)).toBeInTheDocument();
    expect(container.querySelector('#card-node-keychain mark.search-hit')).not.toBeNull();
  });
});
