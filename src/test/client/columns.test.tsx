import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SpecFileData, buildWorkspace, hashText } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { alignmentTargets, buildColumns, cardLights, columnNeighbor } from '../../lib/columns';
import { moveInColumn, setLayout } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';

// Keep the real client; only the write is under the test's control, as in chapterQueue.test.ts.
vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-engine.md', ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run.', '### Lifecycle', 'Steps.', '### Usage', 'Tokens.', '## Agents', 'CLIs. See [[02-interface#margin]].'].join('\n\n')),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.', '#### Deep', 'Skips a level.'].join('\n\n')),
];
const spec = buildWorkspace(FILES);

describe('buildColumns', () => {
  it('puts each depth in its own column, in reading order', () => {
    const columns = buildColumns(spec);
    expect(columns.map((c) => c.groups.flatMap((g) => g.sections.map((s) => s.id)))).toEqual([
      ['engine', 'interface'],
      ['runs', 'agents', 'margin'],
      ['lifecycle', 'usage', 'deep'],
    ]);
  });

  it('groups cards by the section they sit under, and labels each chapter', () => {
    const [top, second, third] = buildColumns(spec);
    expect(top.groups.map((g) => [g.label, g.parentRef, g.sections.length])).toEqual([
      ['01-engine.md', null, 1],
      ['02-interface.md', null, 1],
    ]);
    expect(second.groups.map((g) => [g.label, g.parentRef, g.sections.map((s) => s.id)])).toEqual([
      [null, '01-engine#engine', ['runs', 'agents']],
      [null, '02-interface#interface', ['margin']],
    ]);
    // A heading that skips a level still sits one column to the right of its parent.
    expect(third.groups.map((g) => g.parentRef)).toEqual(['01-engine#runs', '02-interface#margin']);
  });

  it('gives every chapter a group in the first column, with its opening text', () => {
    const withOpening = buildWorkspace([
      file('01-a.md', 'Opening words.\n\n# A\n\nBody.'),
      file('02-empty.md', ''),
      file('03-only-text.md', 'No headings here.'),
    ]);
    const [top] = buildColumns(withOpening);
    expect(top.groups.map((g) => [g.label, g.preamble, g.sections.length])).toEqual([
      ['01-a.md', 'Opening words.', 1],
      ['02-empty.md', null, 0],
      ['03-only-text.md', 'No headings here.', 0],
    ]);
  });

  it('is empty for an empty specification', () => {
    expect(buildColumns(buildWorkspace([]))).toEqual([]);
  });
});

describe('moving and lighting', () => {
  it('moves up and down within a column, across groups and chapters', () => {
    expect(columnNeighbor(spec, '01-engine#agents', 'down')).toBe('02-interface#margin');
    expect(columnNeighbor(spec, '02-interface#margin', 'up')).toBe('01-engine#agents');
    expect(columnNeighbor(spec, '01-engine#runs', 'up')).toBeNull();
    expect(columnNeighbor(spec, '02-interface#deep', 'down')).toBeNull();
    expect(columnNeighbor(spec, null, 'down')).toBe('01-engine#engine');
  });

  it('lights the selection, what is beneath it, its ancestors and its siblings', () => {
    const lights = cardLights(spec, '01-engine#runs');
    expect(Object.fromEntries(lights)).toEqual({
      '01-engine#runs': 'selected',
      '01-engine#lifecycle': 'within',
      '01-engine#usage': 'within',
      '01-engine#engine': 'lineage',
      '01-engine#agents': 'near',
    });
    expect(cardLights(spec, null).size).toBe(0);
  });

  it('names what to bring to the middle of each column', () => {
    expect(Object.fromEntries(alignmentTargets(spec, '01-engine#runs'))).toEqual({
      0: ['01-engine#engine'],
      1: ['01-engine#runs'],
      2: ['01-engine#lifecycle', '01-engine#usage'],
    });
    // A leaf leaves the columns to its right where they are.
    expect([...alignmentTargets(spec, '01-engine#usage').keys()]).toEqual([0, 1, 2]);
    expect([...alignmentTargets(spec, '01-engine#agents').keys()]).toEqual([0, 1]);
  });
});

describe('ColumnsView', () => {
  beforeEach(() => {
    resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
    setFiles(FILES);
    vi.mocked(api.writeFile).mockClear();
  });
  afterEach(cleanup);

  const light = (container: HTMLElement, ref: string) => container.querySelector(`[data-ref="${ref}"]`)?.getAttribute('data-light');

  it('draws one column per depth with every card evenly lit until something is selected', () => {
    const { container } = render(<ColumnsView readOnly={false} />);
    expect([...container.querySelectorAll('.gcol')].map((col) => col.querySelectorAll('.gcard').length)).toEqual([2, 3, 3]);
    expect([...container.querySelectorAll('.ggroup-label')].map((l) => l.textContent)).toEqual(['01-engine.md', '02-interface.md']);
    expect(new Set([...container.querySelectorAll('.gcard')].map((c) => c.getAttribute('data-light')))).toEqual(new Set(['lineage']));
    expect(container.textContent).not.toContain('section:id');
    expect(container.querySelector('.gtrail')).toBeNull();
  });

  it('selects on click and lights the tree around the selection', () => {
    const { container } = render(<ColumnsView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#runs"] .gcard-title')!);
    expect(getState().selectedRef).toBe('01-engine#runs');
    expect(light(container, '01-engine#runs')).toBe('selected');
    expect(light(container, '01-engine#engine')).toBe('lineage');
    expect(light(container, '01-engine#lifecycle')).toBe('within');
    expect(light(container, '01-engine#agents')).toBe('near');
    expect(light(container, '02-interface#margin')).toBe('far');
    expect([...container.querySelectorAll('.gtrail-item')].map((i) => i.textContent)).toEqual(['Engine', 'Runs']);
    // Only the selected card offers its controls.
    expect(container.querySelectorAll('.gcard-add')).toHaveLength(3);
    expect(container.querySelector('[data-ref="01-engine#agents"] .gcard-actions')).toBeNull();
  });

  it('follows the compiled context instead of the tree when highlighting is on', () => {
    setState({ selectedRef: '01-engine#agents', contextHighlight: true });
    const { container } = render(<ColumnsView readOnly={false} />);
    expect(light(container, '01-engine#agents')).toBe('selected');
    expect(light(container, '01-engine#engine')).toBe('within');
    expect(light(container, '02-interface#margin')).toBe('within');
    expect(light(container, '01-engine#runs')).toBe('far');
  });

  it('shows a chapter’s opening text as a card that is not a section, and offers a first section', () => {
    setFiles([file('01-a.md', 'Opening words.\n\n# A\n\nBody.'), file('02-empty.md', '')]);
    setState({ layout: 'columns' });
    const view = render(<ColumnsView readOnly={false} />);
    const opening = view.container.querySelector('.gpreamble')!;
    expect(opening.textContent).toContain('Opening words.');
    expect(opening.getAttribute('data-ref')).toBeNull();
    fireEvent.click(opening);
    expect(getState().selectedRef).toBeNull();
    expect(view.getByText('Add a section')).toBeTruthy();

    // The selected card offers a place above, below and beneath.
    fireEvent.click(view.container.querySelector('[data-ref="01-a#a"]')!);
    expect([...view.container.querySelectorAll('.gcard-add')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Add a section above',
      'Add a section below',
      'Add a subsection',
    ]);
    view.unmount();
    const reading = render(<ColumnsView readOnly />);
    expect(reading.queryByText('Add a section')).toBeNull();
    expect(reading.container.querySelector('.gcard-add')).toBeNull();
  });

  it('edits a card in place on double click, but not in reading mode', () => {
    const { container, rerender } = render(<ColumnsView readOnly={false} />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#engine"] .gcard-title')!);
    const editor = container.querySelector('[data-ref="01-engine#engine"] textarea.editor') as HTMLTextAreaElement;
    expect(editor.value.split('\n')[0]).toBe('# Engine');

    setState({ editingRef: null, selectedRef: '01-engine#runs' });
    rerender(<ColumnsView readOnly />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#runs"] .gcard-title')!);
    expect(container.querySelector('textarea.editor')).toBeNull();
    expect(container.querySelector('.gcard-add')).toBeNull();
    expect(container.querySelector('.gcard-actions')).toBeNull();
  });

  it('keeps the selection when the layout changes, and moves within the column', () => {
    setState({ selectedRef: '01-engine#agents' });
    setLayout('page');
    expect(getState()).toMatchObject({ layout: 'page', view: 'document', selectedRef: '01-engine#agents' });
    setLayout('columns');
    moveInColumn('down');
    expect(getState().selectedRef).toBe('02-interface#margin');
    expect(getState().layout).toBe('columns');
  });

  it('draws the groups of chapters without sections, each offering its first section', () => {
    setFiles([file('01-empty.md', ''), file('02-words.md', 'Just text.')]);
    const view = render(<ColumnsView readOnly={false} />);
    expect(view.queryByText(/no sections to lay out/)).toBeNull();
    expect([...view.container.querySelectorAll('.ggroup-label')].map((label) => label.textContent)).toEqual(['01-empty.md', '02-words.md']);
    expect(view.getAllByText('Add a section')).toHaveLength(2);
    expect(view.container.querySelector('.gcard-add')).toBeNull();
  });

  it('offers the selected card its controls by name, and none of them when reading', () => {
    setState({ selectedRef: '01-engine#runs' });
    const names = ['Run this section', 'Edit this section', 'More actions', 'Add a section above', 'Add a section below', 'Add a subsection'];
    const editing = render(<ColumnsView readOnly={false} />);
    const card = editing.container.querySelector<HTMLElement>('[data-ref="01-engine#runs"]')!;
    for (const name of names) expect(within(card).getByRole('button', { name })).toBeInTheDocument();
    editing.unmount();

    const reading = render(<ColumnsView readOnly />);
    for (const name of names) expect(reading.queryByRole('button', { name })).toBeNull();
  });

  it('adds a section below the selected card when its button is pressed', async () => {
    vi.mocked(api.writeFile).mockImplementation(async (body) => ({
      file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
    }));
    setState({ selectedRef: '01-engine#runs' });
    const view = render(<ColumnsView readOnly={false} />);
    fireEvent.click(view.getByRole('button', { name: 'Add a section below' }));
    await waitFor(() => expect(getState().spec.chapterByKey.get('01-engine')?.sections.map((s) => s.title)).toContain('New section'));
    expect(api.writeFile).toHaveBeenCalledTimes(1);
  });

  it('lists the section actions under More actions', async () => {
    const user = userEvent.setup();
    setState({ selectedRef: '01-engine#runs' });
    const view = render(<ColumnsView readOnly={false} />);
    await user.click(view.getByRole('button', { name: 'More actions' }));
    const menu = view.getByRole('menu');
    for (const label of ['Add section above', 'Add section below', 'Add subsection', 'Move up', 'Move down', 'Promote', 'Demote', 'Mark ready']) {
      expect(within(menu).getByRole('menuitem', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
  });

  it('keeps the selection when a control on the selected card is pressed', () => {
    setState({ selectedRef: '01-engine#runs' });
    const view = render(<ColumnsView readOnly={false} />);
    fireEvent.click(view.getByRole('button', { name: 'Run this section' }));
    expect(getState().selectedRef).toBe('01-engine#runs');
    expect(light(view.container, '01-engine#runs')).toBe('selected');
  });

  it('names the path to the selection in the trail, and selects an item when pressed', () => {
    setState({ selectedRef: '01-engine#lifecycle' });
    const view = render(<ColumnsView readOnly={false} />);
    const trail = view.getByRole('navigation', { name: 'Path to the selected section' });
    expect(within(trail).getAllByRole('button').map((item) => item.textContent)).toEqual(['Engine', 'Runs', 'Lifecycle']);

    fireEvent.click(within(trail).getByRole('button', { name: 'Runs' }));
    expect(getState().selectedRef).toBe('01-engine#runs');
    expect(within(trail).getAllByRole('button').map((item) => item.textContent)).toEqual(['Engine', 'Runs']);
    expect(within(trail).getByRole('button', { name: 'Runs' })).toHaveAttribute('aria-current', 'true');
  });
});
