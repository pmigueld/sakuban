import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, spyOn } from 'bun:test';
import { api } from '../../api/client';
import { buildWorkspace } from '../../core';
import { HistoryTab } from '../../features/margin/OtherTabs';
import { resetState, setState } from '../../store/store';

afterEach(() => {
  cleanup();
  resetState();
});

it('updates the working copy and removes it on revert without reloading section history', async () => {
  const specFor = (text: string) => buildWorkspace([{ path: 'one.md', content: '# One\n' + text, hash: text, mtimeMs: 0 }]);
  const spec = specFor('initial');
  resetState({ spec, git: { head: 'abc', branch: 'main', dirtySpecFiles: [] } });
  const history = spyOn(api, 'sectionHistory').mockResolvedValue([
    { commit: null, title: 'One', source: '# One\ninitial' },
    { commit: { sha: 'abc', shortSha: 'abc', author: 'A', date: '2026-01-01', subject: 'Saved' }, title: 'One', source: '# One\nsaved' },
  ]);
  try {
    const view = render(<HistoryTab section={spec.sections[0]} />);
    await screen.findByText('Uncommitted changes');
    for (const text of ['latest', 'saved']) {
      const next = specFor(text);
      await act(async () => {
        setState({ spec: next });
        view.rerender(<HistoryTab section={next.sections[0]} />);
      });
      expect(view.container.querySelector('.history-version-body')?.textContent).toContain(text);
      expect(Boolean(screen.queryByText('Uncommitted changes'))).toBe(text !== 'saved');
      expect(history).toHaveBeenCalledTimes(1);
    }
  } finally {
    history.mockRestore();
  }
});

it('keeps the expanded commit through sibling edits and reloads on a stable-id rename', async () => {
  const chapter = (title: string, sibling: string) => {
    const content = `# ${title} <!-- section:id="fixed" -->\nbody\n# Other\n${sibling}`;
    return buildWorkspace([{ path: 'one.md', content, hash: content, mtimeMs: 0 }]);
  };
  const spec = chapter('One', 'before');
  resetState({ spec, git: { head: 'abc', branch: 'main', dirtySpecFiles: [] } });
  const history = spyOn(api, 'sectionHistory').mockResolvedValueOnce([
    { commit: { sha: 'abc', shortSha: 'abc', author: 'A', date: '2026-01-01', subject: 'Saved' }, title: 'One', source: '# One\nsaved' },
  ]).mockResolvedValue([]);
  try {
    const view = render(<HistoryTab section={spec.sections[0]} />);
    fireEvent.click(await screen.findByText('Saved'));
    const edit = async (title: string) => {
      const next = chapter(title, 'after');
      expect(next.sections[0].ref).toBe(spec.sections[0].ref);
      await act(async () => {
        setState({ spec: next });
        view.rerender(<HistoryTab section={next.sections[0]} />);
      });
    };
    await edit('One');
    expect(screen.getByText('Saved').closest('button')?.getAttribute('aria-expanded')).toBe('true');
    expect(history).toHaveBeenCalledTimes(1);
    await edit('Renamed');
    expect(history).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Saved')).toBeNull();
  } finally {
    history.mockRestore();
  }
});
