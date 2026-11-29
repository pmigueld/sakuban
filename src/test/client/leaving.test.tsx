import { afterEach, beforeEach, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import { hashText, type SpecFileData } from '../../core';
import App from '../../App';
import { reorderSection, resetSession, startEditing } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { writeFile: vi.fn(), workspace: vi.fn(), agents: vi.fn(), runs: vi.fn() },
    subscribeToServer: vi.fn(() => () => {}),
  };
});

const chapter = (content: string): SpecFileData => ({ path: 'notes.md', content, hash: hashText(content), mtimeMs: 0 });
const initial = chapter('# Notes\n\n## Payment\n\nOriginal terms.');

beforeEach(() => {
  vi.clearAllMocks();
  resetState({ phase: 'ready', layout: 'page', contentsOpen: false });
  setFiles([initial]);
  mocked(api.writeFile).mockImplementation(async ({ content }) => ({ file: chapter(content) }));
  mocked(api.workspace).mockResolvedValue({
    name: 'Notes', root: '/notes', specDir: 'spec', files: [initial], git: null, runMode: 'read-only',
    runs: { available: false, reason: null },
  });
  mocked(api.agents).mockResolvedValue([]);
  mocked(api.runs).mockResolvedValue([]);
});
afterEach(() => { cleanup(); resetSession(); });

it('moving a trailing open fence keeps the preceding sibling addressable', async () => {
  setFiles([chapter(['# Notes', '## Terms', 'Do not lose these terms.', '## Example', '```sql', 'SELECT 1'].join('\n'))]);
  await reorderSection('notes#example', 'up');
  expect(getState().spec.sectionByRef.get('notes#terms')?.body).toBe('Do not lose these terms.');
});

it('closing a browser tab with a dirty section requests a chance to keep it', async () => {
  await act(async () => { render(<App />); });
  await act(async () => startEditing('notes#payment'));
  await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'My only copy' } }); });
  const leaving = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
});
