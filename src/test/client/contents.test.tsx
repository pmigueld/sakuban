import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Run, SpecFileData, hashText } from '../../core';
import { Contents } from '../../features/contents/Contents';
import { getState, resetState, setFiles, setState } from '../../store/store';

const mocks = vi.hoisted(() => ({ renameChapter: vi.fn(), deleteChapter: vi.fn() }));

vi.mock('../../store/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/actions')>()),
  renameChapter: mocks.renameChapter,
  deleteChapter: mocks.deleteChapter,
}));

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file(
    '01-engine.md',
    ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run.', '### Lifecycle', 'Steps.', '### Usage', 'Tokens.', '## Agents', 'CLIs.'].join('\n\n')
  ),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.'].join('\n\n')),
];

const run = (id: string, sectionRef: string, status: string): Run =>
  ({ id, sectionRef, status, createdAt: `2026-11-15T10:0${id}` }) as unknown as Run;

const rowOf = (title: string) => screen.getByText(title, { selector: 'span' }).closest<HTMLElement>('[data-slot="tree-label"]')!;
const itemOf = (name: RegExp) => screen.getByRole('treeitem', { name });

beforeEach(() => {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles(FILES);
  mocks.renameChapter.mockReset();
  mocks.deleteChapter.mockReset();
});
afterEach(cleanup);

describe('Contents', () => {
  it('lists the chapters, and their sections in outline order at the headings’ levels', () => {
    render(<Contents readOnly={false} />);
    expect(screen.getByRole('treeitem', { name: /Interface/ })).toBeInTheDocument();
    expect(itemOf(/Runs/)).toHaveAttribute('aria-level', '2');
    expect(itemOf(/Lifecycle/)).toHaveAttribute('aria-level', '3');
    expect(itemOf(/Usage/)).toHaveAttribute('aria-level', '3');
    expect(itemOf(/Agents/)).toHaveAttribute('aria-level', '2');
    expect(itemOf(/Margin/)).toHaveAttribute('aria-level', '2');
    expect(itemOf(/Engine/)).toHaveAttribute('aria-level', '1');
    const labels = [...document.querySelectorAll('[data-slot="tree-label"]')].map((label) => label.textContent);
    expect(labels.indexOf('Engine')).toBeLessThan(labels.indexOf('Runs'));
    expect(labels.indexOf('Runs')).toBeLessThan(labels.indexOf('Lifecycle'));
    expect(labels.indexOf('Usage')).toBeLessThan(labels.indexOf('Agents'));
  });

  it('does not list a chapter’s title section twice', () => {
    render(<Contents readOnly={false} />);
    expect(screen.getAllByText('Engine')).toHaveLength(1);
    expect(screen.getAllByText('Interface')).toHaveLength(1);
  });

  it('marks the selected section and the sections above it on the path', () => {
    setState({ selectedRef: '01-engine#lifecycle' });
    render(<Contents readOnly={false} />);
    expect(rowOf('Lifecycle')).toHaveAttribute('data-selected');
    expect(rowOf('Runs')).toHaveAttribute('data-lineage', 'true');
    expect(rowOf('Runs')).not.toHaveAttribute('data-selected');
  });

  it('selects a section when its row is pressed', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    await user.click(screen.getByText('Usage'));
    expect(getState().selectedRef).toBe('01-engine#usage');
    expect(rowOf('Usage')).toHaveAttribute('data-selected');
  });

  it('moves through the rows with the arrow keys, and Enter selects', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    itemOf(/Engine/).focus();
    await user.keyboard('{ArrowDown}');
    expect(itemOf(/Runs/)).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(itemOf(/Lifecycle/)).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(getState().selectedRef).toBe('01-engine#lifecycle');
  });

  it('collapses and expands a chapter from its indicator', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    const indicator = itemOf(/Engine/).querySelector<HTMLElement>('[data-slot="tree-indicator"]')!;
    await user.click(indicator);
    expect(screen.queryByText('Runs')).not.toBeInTheDocument();
    expect(screen.queryByText('Lifecycle')).not.toBeInTheDocument();
    expect(getState().selectedRef).toBeNull();
    await user.click(indicator);
    expect(screen.getByText('Runs')).toBeInTheDocument();
    expect(screen.getByText('Lifecycle')).toBeInTheDocument();
  });

  it('shows a status dot and a run count, with a pulse while a run is active', () => {
    setState({ runs: [run('1', '01-engine#runs', 'running'), run('2', '01-engine#runs', 'done')] });
    const { container } = render(<Contents readOnly={false} />);
    expect(container.querySelector('[data-slot="tree-label"] .ui-dot[data-status="ready"]')).toBeInTheDocument();
    const count = rowOf('Runs').querySelector('.contents-count')!;
    expect(count).toHaveTextContent('2');
    expect(count.querySelector('.ui-dot[data-run="running"]')).toBeInTheDocument();
  });

  it('opens the chapter menu, which renames the file on Enter', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Actions for Engine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename file' }));
    const input = screen.getByLabelText('Chapter file name');
    expect(input).toHaveValue('01-engine.md');
    await user.clear(input);
    await user.type(input, '03-renamed.md{Enter}');
    expect(mocks.renameChapter).toHaveBeenCalledWith('01-engine', '03-renamed.md');
  });

  it('pressing the chapter menu neither selects nor collapses the chapter', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Actions for Engine' }));
    await user.keyboard('{Escape}');
    expect(getState().selectedRef).toBeNull();
    expect(screen.getByText('Runs')).toBeInTheDocument();
  });

  it('keeps the chapter menu out of the arrow-key path', async () => {
    const user = userEvent.setup();
    render(<Contents readOnly={false} />);
    itemOf(/Engine/).focus();
    await user.keyboard('{ArrowDown}');
    expect(itemOf(/Runs/)).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(itemOf(/Engine/)).toHaveFocus();
  });

  it('lists every section of a chapter whose first heading is not its title', async () => {
    const user = userEvent.setup();
    setFiles([file('03-project.md', ['---', 'title: Project', '---', '', '## First task <!-- section:id="first" status="ready" -->', '', 'One.', '', '## Second task', '', 'Two.'].join('\n'))]);
    render(<Contents readOnly={false} />);
    expect(itemOf(/^Project/)).toBeInTheDocument();
    expect(itemOf(/First task/)).toHaveAttribute('aria-level', '2');
    expect(itemOf(/Second task/)).toHaveAttribute('aria-level', '2');
    expect(rowOf('Project').querySelector('.ui-dot')).toBeNull();
    expect(rowOf('First task').querySelector('[data-status="ready"]')).not.toBeNull();

    await user.click(rowOf('Project'));
    expect(getState().selectedRef).toBe('03-project#first');
    expect(rowOf('First task')).toHaveAttribute('data-selected');
    expect(rowOf('Project')).not.toHaveAttribute('data-selected');
  });

  it('asks before deleting a chapter, and does nothing when the answer is no', async () => {
    const user = userEvent.setup();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Contents readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Actions for Engine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete chapter' }));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('01-engine.md is removed from disk.'));
    expect(mocks.deleteChapter).not.toHaveBeenCalled();
    ask.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Actions for Engine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete chapter' }));
    expect(mocks.deleteChapter).toHaveBeenCalledWith('01-engine');
    ask.mockRestore();
  });

  it('does not delete a chapter that changed while the question was open', async () => {
    const user = userEvent.setup();
    const ask = vi.spyOn(window, 'confirm').mockImplementation(() => {
      setFiles([file('01-engine.md', `${FILES[0].content}\n\n## Important new work\n\nNot seen yet.`), FILES[1]]);
      return true;
    });
    render(<Contents readOnly={false} />);
    await user.click(screen.getByRole('button', { name: 'Actions for Engine' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete chapter' }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(mocks.deleteChapter).not.toHaveBeenCalled();
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/01-engine\.md changed while the question was open/);
    ask.mockRestore();
  });

  it('shows no new-chapter button and no chapter menus when read-only', () => {
    render(<Contents readOnly />);
    expect(screen.queryByRole('button', { name: 'New chapter' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });
});
