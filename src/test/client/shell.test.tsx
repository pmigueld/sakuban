import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { Run, SpecFileData, buildWorkspace, emptyUsage, hashText } from '../../core';
import App from '../../App';
import { QuickSwitcher } from '../../features/shell/QuickSwitcher';
import { TopBar } from '../../features/shell/TopBar';
import { api } from '../../api/client';
import { startEditing } from '../../store/actions';
import { getState, resetState } from '../../store/store';

vi.mock('../../store/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/actions')>();
  return { ...actual, loadWorkspace: vi.fn(async () => undefined), connect: vi.fn(() => () => undefined) };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-engine.md', ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run starts here.', '## Agents', 'CLIs.'].join('\n\n')),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.'].join('\n\n')),
];

const appearance = () => ({
  mode: 'system' as const,
  palette: 'neutral' as const,
  accent: 'blue' as const,
  onMode: vi.fn(),
  onPalette: vi.fn(),
  onAccent: vi.fn(),
});

const FIXTURE = { phase: 'ready', connected: true, layout: 'columns', view: 'document', contentsOpen: false, marginOpen: false } as const;
const setStore = (patch: Parameters<typeof resetState>[0]) => act(() => resetState({ ...FIXTURE, spec: buildWorkspace(FILES), ...patch }));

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

beforeEach(() => {
  localStorage.clear();
  setStore({});
});

afterEach(() => {
  cleanup();
  resetState();
});

describe('the view switch', () => {
  it.each([
    ['Columns', 'document', 'columns'],
    ['Document', 'document', 'page'],
  ] as const)('leaves every view unselected in Compare until %s is clicked', async (label, view, layout) => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
    setStore({ view: 'compare' });
    const group = screen.getByRole('radiogroup', { name: 'View' });
    expect(group.querySelector('[data-checked], [aria-checked="true"]')).toBeNull();
    expect(group.querySelector('[data-slot="segmented-control-indicator"]')).toBeNull();
    await user.click(within(group).getByRole('radio', { name: label }));
    expect(getState()).toMatchObject({ view, layout });
  });

  it('shows the layout in use', async () => {
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
    const group = screen.getByRole('radiogroup', { name: 'View' });
    expect(within(group).getByRole('radio', { name: 'Columns' })).toHaveAttribute('aria-checked', 'true');

    setStore({ layout: 'page' });
    expect(within(group).getByRole('radio', { name: 'Document' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: 'Columns' })).toHaveAttribute('aria-checked', 'false');
  });

  it('chooses the layout for Columns and Document', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('radio', { name: 'Document' }));
    expect(getState()).toMatchObject({ layout: 'page', view: 'document' });

    await user.click(screen.getByRole('radio', { name: 'Columns' }));
    expect(getState()).toMatchObject({ layout: 'columns', view: 'document' });
  });

  it('keeps the chosen layout in storage, so the next visit opens on it', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
    await user.click(screen.getByRole('radio', { name: 'Document' }));
    expect(localStorage.getItem('sakuban_layout')).toBe('page');
  });
});

describe('the toggles in the header', () => {
  it('press the contents, reading and margin toggles as the store and the reading mode say', () => {
    const { rerender } = render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
    const contents = screen.getByRole('button', { name: 'Toggle the contents column' });
    const reading = screen.getByRole('button', { name: 'Reading mode' });
    const margin = screen.getByRole('button', { name: 'Toggle the margin column' });
    expect(contents).toHaveAttribute('aria-pressed', 'false');
    expect(reading).toHaveAttribute('aria-pressed', 'false');
    expect(margin).toHaveAttribute('aria-pressed', 'false');

    setStore({ contentsOpen: true, marginOpen: true, view: 'document' });
    expect(contents).toHaveAttribute('aria-pressed', 'true');
    expect(margin).toHaveAttribute('aria-pressed', 'true');

    setStore({ view: 'compare' });
    expect(margin).toHaveAttribute('aria-pressed', 'false');

    rerender(<TopBar readOnly onToggleReadOnly={vi.fn()} {...appearance()} />);
    expect(reading).toHaveAttribute('aria-pressed', 'true');
  });

  it('turn the contents column on and off through the store', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
    await user.click(screen.getByRole('button', { name: 'Toggle the contents column' }));
    expect(getState().contentsOpen).toBe(true);
    expect(screen.getByRole('button', { name: 'Toggle the contents column' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the runs in progress in the header', () => {
  it('opens the only run in progress: its section selected, the margin on its Runs tab, and that run open', async () => {
    const user = userEvent.setup();
    setStore({ runs: [runOf('one')], selectedRef: '02-interface#margin' });
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('button', { name: '1 run in progress' }));
    expect(getState()).toMatchObject({
      view: 'document',
      selectedRef: '01-engine#runs',
      marginOpen: true,
      marginTab: 'runs',
      openRunId: 'one',
    });
  });

  it('offers each run in progress in a menu by section title and agent, and opens the one chosen', async () => {
    const user = userEvent.setup();
    setStore({
      runs: [
        runOf('one'),
        runOf('two', { sectionRef: '02-interface#margin', sectionTitle: 'Margin', status: 'queued', agentId: 'pi', agentLabel: 'Pi' }),
        runOf('done', { sectionRef: '01-engine#agents', sectionTitle: 'Agents', status: 'succeeded', finishedAt: '2026-11-29T02:00:00.000Z' }),
      ],
    });
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    expect(screen.queryByRole('button', { name: '1 run in progress' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '2 runs in progress' }));
    expect(screen.queryByRole('menuitem', { name: /Agents/ })).toBeNull();

    await user.click(await screen.findByRole('menuitem', { name: /Margin · Pi/ }));
    expect(getState()).toMatchObject({
      view: 'document',
      selectedRef: '02-interface#margin',
      marginOpen: true,
      marginTab: 'runs',
      openRunId: 'two',
    });
  });

  it('opens a run whose section is no longer in the document, leaving the selection where it was', async () => {
    const user = userEvent.setup();
    setStore({ runs: [runOf('gone', { sectionRef: '09-retired#old', sectionTitle: 'The old plan' })], selectedRef: '01-engine#runs' });
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('button', { name: '1 run in progress' }));
    expect(getState()).toMatchObject({
      view: 'document',
      selectedRef: '01-engine#runs',
      marginOpen: true,
      marginTab: 'runs',
      openRunId: 'gone',
    });
  });
});

describe('the Appearance menu', () => {
  it('offers the colour sets, the modes and the accents, and no theme choice', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByText('Colours')).toBeInTheDocument();
    expect(screen.getByText('Mode')).toBeInTheDocument();
    expect(screen.getByText('Accent')).toBeInTheDocument();
    expect(screen.queryByText('Theme')).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Retro' })).not.toBeInTheDocument();
  });

  it('chooses a mode and an accent, and stays open for each', async () => {
    const user = userEvent.setup();
    const props = appearance();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...props} />);

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(props.onMode).toHaveBeenCalledWith('dark');
    expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toBeInTheDocument();

    await user.click(screen.getByRole('menuitemradio', { name: 'Violet' }));
    expect(props.onAccent).toHaveBeenCalledWith('violet');
    expect(screen.getByRole('menuitemradio', { name: 'Violet' })).toBeInTheDocument();
  });
});

describe('the Appearance menu colours', () => {
  it('offers the three colour sets under Colours', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByText('Colours')).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Neutral' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Catppuccin' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Solarized' })).toBeInTheDocument();
  });

  it('chooses a colour set and stays open', async () => {
    const user = userEvent.setup();
    const props = appearance();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...props} />);

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Catppuccin' }));
    expect(props.onPalette).toHaveBeenCalledWith('catppuccin');
    expect(screen.getByRole('menuitemradio', { name: 'Catppuccin' })).toBeInTheDocument();
  });

  it('gives each accent swatch its accent name and no colour of its own', async () => {
    const user = userEvent.setup();
    render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);

    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    for (const name of ['Blue', 'Emerald', 'Violet', 'Amber']) {
      const swatch = screen.getByRole('menuitemradio', { name }).querySelector('.accent-swatch');
      expect(swatch).toHaveAttribute('data-accent', name.toLowerCase());
      expect(swatch?.getAttribute('style') ?? '').toBe('');
    }
  });
});

describe('the quick switcher', () => {
  it('opens from the store flag and lists the sections that match the query', async () => {
    const user = userEvent.setup();
    setStore({ switcherOpen: true });
    render(<QuickSwitcher />);
    expect(screen.getByRole('dialog', { name: 'Find a chapter or section' })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Find a chapter, a section, or some text'), 'runs');
    const list = screen.getByRole('listbox');
    expect(within(list).getByText('Runs')).toBeInTheDocument();
    expect(within(list).queryByText('Margin')).not.toBeInTheDocument();
  });

  it('selects the highlighted hit with Enter and closes', async () => {
    const user = userEvent.setup();
    setStore({ switcherOpen: true });
    render(<QuickSwitcher />);

    await user.type(screen.getByPlaceholderText('Find a chapter, a section, or some text'), 'margin');
    await user.keyboard('{Enter}');

    expect(getState().selectedRef).toBe('02-interface#margin');
    expect(getState().switcherOpen).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Find a chapter or section' })).not.toBeInTheDocument());
  });

  it('starts each opening with an empty query', async () => {
    const user = userEvent.setup();
    setStore({ switcherOpen: true });
    render(<QuickSwitcher />);
    await user.type(screen.getByPlaceholderText('Find a chapter, a section, or some text'), 'agents');

    setStore({ switcherOpen: false });
    setStore({ switcherOpen: true });
    expect(await screen.findByPlaceholderText('Find a chapter, a section, or some text')).toHaveValue('');
  });
});

describe('the frame', () => {
  it.each(['columns', 'page'] as const)('waits with one card to write when there are no chapters, in the %s layout', async (layout) => {
    setStore({ spec: buildWorkspace([]), layout });
    render(<App />);
    const title = await screen.findByPlaceholderText('Title of your specification…');
    expect(document.activeElement).toBe(title);
    expect(screen.getByPlaceholderText('Start describing what to build…')).toBeInTheDocument();
    expect(screen.getByText('spec/00-….md')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });

  it('goes into reading mode only once the open text is saved, and stays out of it with the editor when it cannot be', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(api, 'writeFile').mockRejectedValue(new Error('The disk is full'));
    setStore({ selectedRef: '01-engine#runs' });
    render(<App />);
    act(() => startEditing('01-engine#runs'));
    await user.type(screen.getByLabelText('Text'), ' More.');

    await user.click(screen.getByRole('button', { name: 'Reading mode' }));
    expect(await screen.findByText('Not saved. The disk is full')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reading mode' })).toHaveAttribute('aria-pressed', 'false');
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('A run starts here. More.');

    write.mockImplementation(async (body) => ({ file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 } }));
    await user.click(screen.getByRole('button', { name: 'Reading mode' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reading mode' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.queryByLabelText('Text')).toBeNull();
    expect(getState().spec.sectionByRef.get('01-engine#runs')?.body).toBe('A run starts here. More.');
    write.mockRestore();
  });

  it('shows the columns when there are chapters to lay out', async () => {
    setStore({});
    render(<App />);
    expect(screen.queryByPlaceholderText('Title of your specification…')).not.toBeInTheDocument();
  });
});
