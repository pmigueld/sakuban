import '@testing-library/jest-dom/vitest';
import { act, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { emptyUsage, hashText, type Run, type SpecFileData } from '../../core';
import { ShortcutSheet } from '../../features/shell/ShortcutSheet';
import { TopBar } from '../../features/shell/TopBar';
import { useKeyboard } from '../../features/shell/useKeyboard';
import { shortcutKey } from '../../features/shell/shortcuts';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [file('01-keys.md', ['# One', '', '## A', '', 'A words.'].join('\n'))];

function Keyboard({ children }: { children: ReactNode }) {
  useKeyboard(false);
  return <>{children}</>;
}

function loadKeyboard(): void {
  resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
  setFiles(FILES);
  act(() => setState({ selectedRef: '01-keys#a' }));
}

function topBar() {
  return (
    <TopBar
      readOnly={false}
      onToggleReadOnly={vi.fn()}
      mode="system"
      palette="neutral"
      accent="blue"
      onMode={vi.fn()}
      onPalette={vi.fn()}
      onAccent={vi.fn()}
    />
  );
}

const RUN_FILES = [file('01-engine.md', ['# Engine <!-- section:id="engine" -->', '', 'Intro.', '', '## Runs <!-- section:id="runs" -->', '', 'A run starts here.'].join('\n'))];

function runOf(id: string, overrides: Partial<Run> = {}): Run {
  return {
    id,
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: null,
    model: null,
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'rev-a',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'running',
    endReason: null,
    createdAt: '2026-11-29T01:00:00.000Z',
    startedAt: '2026-11-29T01:00:01.000Z',
    finishedAt: null,
    startCommit: null,
    startBranch: 'main',
    baseCommit: null,
    branch: `sakuban/${id}`,
    worktreePath: `/tmp/wt/${id}`,
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
    ...overrides,
  } as Run;
}

function loadRuns(layout: 'page' | 'columns', runs: Run[]): void {
  resetState({ phase: 'ready', connected: true, view: 'document', layout, contentsOpen: false, marginOpen: false });
  setFiles(RUN_FILES);
  act(() => setState({ runs, selectedRef: null, scrollNonce: 0 }));
}

afterEach(() => {
  cleanup();
  act(() => {
    const session = getState().editSession;
    session?.actor.send({ type: 'CLOSE' });
  });
  localStorage.clear();
});

describe('aria-keyshortcuts names the key the keyboard listens for', () => {
  it('gives a single-letter shortcut in lower case, so it is not read as Shift plus the letter', () => {
    expect(shortcutKey('run')).toBe('r');
    expect(shortcutKey('more')).toBe('m');
    expect(shortcutKey('edit')).toBe('Enter');
  });
});

describe('the shortcut sheet follows the mode', () => {
  it('leaves out the keys that do nothing in reading mode, and keeps the rest', async () => {
    localStorage.setItem('sakuban_read_only', 'true');
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    const view = render(<ShortcutSheet />);
    act(() => setState({ shortcutSheetOpen: true }));
    await screen.findByRole('dialog');
    const ids = [...document.querySelectorAll<HTMLElement>('[data-shortcut]')].map((row) => row.dataset.shortcut);
    for (const id of ['edit', 'more', 'add-above', 'add-below', 'add-subsection', 'move-up', 'move-down', 'undo', 'redo']) {
      expect(ids).not.toContain(id);
    }
    for (const id of ['find', 'previous', 'next', 'run', 'highlight', 'contents', 'margin', 'shortcuts']) expect(ids).toContain(id);
    expect(screen.queryByRole('heading', { name: 'Sections' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'History' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Moving' })).toBeInTheDocument();
    view.unmount();
  });

  it('still lists every shortcut outside reading mode', async () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    const view = render(<ShortcutSheet />);
    act(() => setState({ shortcutSheetOpen: true }));
    await screen.findByRole('dialog');
    const ids = [...document.querySelectorAll<HTMLElement>('[data-shortcut]')].map((row) => row.dataset.shortcut);
    for (const id of ['edit', 'more', 'add-above', 'add-below', 'undo', 'redo']) expect(ids).toContain(id);
    expect(screen.getByRole('heading', { name: 'Sections' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'History' })).toBeInTheDocument();
    view.unmount();
  });
});

describe('Enter belongs to whatever can be activated by it', () => {
  it('does not edit the section when Enter is pressed on a summary or a role="button" element', () => {
    const targets: Array<[string, ReactNode]> = [
      ['summary', <summary data-testid="target">More</summary>],
      ['role=button', <div role="button" tabIndex={0} data-testid="target">Action</div>],
    ];
    for (const [name, target] of targets) {
      cleanup();
      loadKeyboard();
      const view = render(
        <Keyboard>
          <div>
            <p data-testid="text">Some text.</p>
            <details>{target}</details>
          </div>
        </Keyboard>
      );
      const element = screen.getByTestId('target');
      const notPrevented = fireEvent.keyDown(element, { key: 'Enter' });
      expect({ name, editing: getState().editingRef, notPrevented }).toEqual({ name, editing: null, notPrevented: true });
      view.unmount();
    }
  });

  it('still edits the section when Enter is pressed on the page itself', () => {
    loadKeyboard();
    const view = render(
      <Keyboard>
        <p data-testid="text">Some text.</p>
      </Keyboard>
    );
    const notPrevented = fireEvent.keyDown(screen.getByTestId('text'), { key: 'Enter' });
    expect(notPrevented).toBe(false);
    expect(getState().editingRef).toBe('01-keys#a');
    view.unmount();
  });
});

describe('the run in progress in the header brings its section into view', () => {
  it.each(['page', 'columns'] as const)('scrolls to the running section from the chip in %s', async (layout) => {
    const user = userEvent.setup();
    loadRuns(layout, [runOf('r1')]);
    render(topBar());
    await user.click(screen.getByRole('button', { name: /1 run in progress/ }));
    expect(getState().selectedRef).toBe('01-engine#runs');
    expect(getState().scrollNonce).toBeGreaterThan(0);
  });

  it.each(['page', 'columns'] as const)('scrolls to the running section chosen from the menu in %s', async (layout) => {
    const user = userEvent.setup();
    loadRuns(layout, [runOf('r1'), runOf('r2', { agentLabel: 'Codex', model: 'gpt-6' })]);
    render(topBar());
    await user.click(screen.getByRole('button', { name: /2 runs in progress/ }));
    const items = await screen.findAllByRole('menuitem');
    await user.click(items[0]);
    expect(getState().selectedRef).toBe('01-engine#runs');
    expect(getState().scrollNonce).toBeGreaterThan(0);
  });
});
