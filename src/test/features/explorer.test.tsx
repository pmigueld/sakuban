import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App';
import { installTauriMock } from '../../dev/tauriMock';
import { openInitialSession } from '../../lib/session';

describe('Files panel (desktop, mocked shell)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sakuban_sidebar_view', 'files');
    installTauriMock();
  });

  it('opens a folder, lists spec files and creates a new spec that opens', async () => {
    const session = await openInitialSession();
    const { container } = render(<App initialSession={session} />);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open folder/ }));
    });
    await waitFor(() => expect(screen.getByText('research')).toBeInTheDocument());
    expect(screen.getAllByText('SPEC.md').length).toBeGreaterThan(0);
    expect(screen.queryByText('src')).toBeNull(); // folders without specs are hidden

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New spec' }));
    });
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Payments' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    });

    await waitFor(() =>
      expect(within(container.querySelector('footer')!).getByText('/Users/demo/projects/acme/Payments.md')).toBeInTheDocument()
    );
    expect(screen.getByText('Payments.md')).toBeInTheDocument();
    expect(container.querySelector('#card-node-overview')).not.toBeNull(); // template content
  });
});
