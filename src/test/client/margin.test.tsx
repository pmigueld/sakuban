import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SpecFileData, hashText } from '../../core';
import { Margin } from '../../features/margin/Margin';
import { getState, resetState, setFiles } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-engine.md', ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run. See [[02-interface#margin]].'].join('\n\n')),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.'].join('\n\n')),
];

/** Every read the margin's tabs make answers with an empty list, so no tab waits on the server. */
function answerEmpty() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
}

describe('Margin', () => {
  beforeEach(() => {
    answerEmpty();
    resetState({ phase: 'ready', marginOpen: true, info: { name: 'ws', root: '/ws', specDir: 'spec' } });
    setFiles(FILES);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const selectSection = (ref: string) => resetState({ ...getState(), selectedRef: ref, phase: 'ready' });

  it('lists its four tabs by name, with the stored tab selected', () => {
    selectSection('01-engine#engine');
    render(<Margin readOnly={false} />);
    const list = screen.getByRole('tablist', { name: 'About this section' });
    const tabs = within(list).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Runs', 'Context', 'History', 'Links']);
    expect(screen.getByRole('tab', { name: 'Runs' })).toHaveAttribute('aria-selected', 'true');
  });

  it('follows the stored tab when it changes elsewhere', () => {
    selectSection('01-engine#engine');
    resetState({ ...getState(), marginTab: 'links' });
    render(<Margin readOnly={false} />);
    expect(screen.getByRole('tab', { name: 'Links' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Links from this section')).toBeInTheDocument();
  });

  it('shows the chosen tab, and stores it when the reader presses it', async () => {
    selectSection('01-engine#engine');
    const user = userEvent.setup();
    render(<Margin readOnly={false} />);
    await user.click(screen.getByRole('tab', { name: 'History' }));
    expect(getState().marginTab).toBe('history');
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('This workspace is not a git repository, so there is no history to show.', { exact: false })).toBeInTheDocument();
  });

  it('moves between tabs with the arrow keys', async () => {
    selectSection('01-engine#engine');
    const user = userEvent.setup();
    render(<Margin readOnly={false} />);
    screen.getByRole('tab', { name: 'Runs' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(getState().marginTab).toBe('context');
    expect(screen.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(getState().marginTab).toBe('runs');
  });

  it('asks for a section in every tab while none is selected', async () => {
    const user = userEvent.setup();
    render(<Margin readOnly={false} />);
    const invitation = /Select a section in the document/;
    expect(screen.getByText(invitation)).toBeInTheDocument();
    for (const name of ['Context', 'History', 'Links']) {
      await user.click(screen.getByRole('tab', { name }));
      expect(screen.getByText(invitation)).toBeInTheDocument();
    }
  });

  it('closes the margin from its close button, found by name', async () => {
    selectSection('01-engine#engine');
    const user = userEvent.setup();
    render(<Margin readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Close the margin' }));
    expect(getState().marginOpen).toBe(false);
  });

  it('sets the scope from the Scope control, and turns context highlighting on and off', async () => {
    selectSection('02-interface#margin');
    resetState({ ...getState(), marginTab: 'context' });
    const user = userEvent.setup();
    render(<Margin readOnly={false} />);

    const scope = screen.getByRole('radiogroup', { name: 'Scope' });
    await user.click(within(scope).getByText('Chain'));
    expect(getState().scope).toBe('chain');

    const highlight = screen.getByRole('switch', { name: 'Show in document' });
    expect(highlight).not.toBeChecked();
    await user.click(highlight);
    expect(getState().contextHighlight).toBe(true);
    expect(screen.getByRole('switch', { name: 'Show in document' })).toBeChecked();

    await user.click(screen.getByRole('switch', { name: 'Show in document' }));
    expect(getState().contextHighlight).toBe(false);
  });
});
