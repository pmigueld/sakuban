import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, mock, vi } from 'bun:test';
import { mocked } from '../mocks';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api, subscribeToServer } from '../../api/client';
import { type Run, type RunEvent, emptyUsage, hashText } from '../../core';
import { CompareView } from '../../features/compare/CompareView';
import { Margin } from '../../features/margin/Margin';
import { RunDetail } from '../../features/margin/RunDetail';
import { RunsTab } from '../../features/margin/RunsTab';
import { handleServerEvent, connect, loadWorkspace, openRun, resetSession } from '../../store/actions';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';

const real = { ...(await import('../../api/client')) };
mock.module('../../api/client', () => ({
  ...real,
  api: { workspace: vi.fn(), agents: vi.fn(), runs: vi.fn(), runEvents: vi.fn(), writeFile: vi.fn(), decideProposal: vi.fn() },
  subscribeToServer: vi.fn(() => () => {}),
}));

const content = '# Billing\n\n## Terms\n\nOriginal terms.';
const file = (source: string) => ({ path: 'billing.md', content: source, mtimeMs: 0, hash: hashText(source) });
const ref = 'billing#terms';

function run(id: string, overrides: Partial<Run> = {}): Run {
  return {
    id, sectionRef: ref, sectionTitle: 'Terms', scope: 'slice', coveredRefs: [ref],
    agentId: 'fixture', agentLabel: 'Stand-in', agentVersion: null, model: id, resolvedModel: null, effort: null,
    command: [], sessionId: null, parentRunId: null, revision: 'aaaa1111', contextChars: 0, contextTokensEstimate: 0,
    contextParts: [], status: 'succeeded', endReason: 'completed', createdAt: '2026-11-20T10:00:00Z',
    startedAt: '2026-11-20T10:00:00Z', finishedAt: '2026-11-20T10:01:00Z', startCommit: null, startBranch: 'main',
    baseCommit: null, branch: 'work/terms', worktreePath: '/work/terms', worktreeRemoved: false,
    usage: emptyUsage(), outcome: null, verdict: null, error: null, exitCode: 0, ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetState({ phase: 'ready', runMode: 'read-only', selectedRef: ref });
  setFiles([file(content)]);
  mocked(api.workspace).mockResolvedValue({
    name: 'Billing', root: '/billing', specDir: 'spec', files: [file(content)], git: null, runMode: 'read-only',
    runs: { available: false, reason: null },
  });
  mocked(api.agents).mockResolvedValue([]);
  mocked(api.runs).mockResolvedValue([]);
});
afterEach(() => { cleanup(); resetSession(); vi.restoreAllMocks(); });

it('a failed run history read never says nothing has been run', async () => {
  mocked(api.runs).mockRejectedValueOnce(new Error('Run records unavailable'));
  await loadWorkspace();
  const section = getState().spec.sectionByRef.get(ref)!;
  await act(async () => { render(<RunsTab section={section} readOnly />); });
  expect(screen.queryByText(/Nothing has been run yet/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Nothing has been run against this section/)).not.toBeInTheDocument();
});

it('a failed run history read leaves no empty-list wording in the Runs tab', async () => {
  mocked(api.runs).mockRejectedValueOnce(new Error('Run records unavailable'));
  await loadWorkspace();
  const section = getState().spec.sectionByRef.get(ref)!;
  await act(async () => { render(<RunsTab section={section} readOnly />); });
  expect(screen.getByText(/The record of runs could not be read: Run records unavailable/)).toBeInTheDocument();
  expect(screen.queryByText(/start a run from its margin|Runs are not available/)).not.toBeInTheDocument();
});

it('the live log fills a gap after reconnect while the same run stays active', async () => {
  const active = run('one', { status: 'running', finishedAt: null, endReason: null });
  const logged = (seq: number, text: string): RunEvent => ({ seq, kind: 'text', text, at: active.createdAt });
  const first = logged(1, 'Before disconnection');
  const missed = logged(2, 'While disconnected');
  const last = logged(3, 'After reconnection');
  mocked(api.runs).mockResolvedValue([active]);
  mocked(api.runEvents).mockResolvedValue([first]);
  connect();
  const [publish, status] = mocked(subscribeToServer).mock.calls[0];
  status(true);
  await loadWorkspace();
  function Detail() {
    const record = useApp((s) => s.runs[0]);
    return <RunDetail run={record} readOnly />;
  }
  await act(async () => { render(<Detail />); });
  expect(screen.getByText(first.text)).toBeInTheDocument();
  await act(async () => {
    status(false);
    mocked(api.runEvents).mockResolvedValue([first, missed, last]);
    status(true);
    publish({ type: 'run-event', runId: active.id, event: last });
  });
  expect(screen.getByText(last.text)).toBeInTheDocument();
  expect(screen.queryAllByText(missed.text)).toHaveLength(1);
});

it('read-only comparison still shows which result was adopted', () => {
  setState({ runs: [run('a', { verdict: 'adopted' }), run('b')], compareIds: ['a', 'b'] });
  render(<CompareView readOnly={false} />);
  expect(screen.queryAllByText(/^adopted$/i)).toHaveLength(1);
});

it('a comparison of two superseded revisions distinguishes the instructions', () => {
  const runs = [run('a', { revision: '1111aaaa' }), run('b', { revision: '2222bbbb' })];
  setState({ runs, compareIds: runs.map((r) => r.id) });
  const { container } = render(<CompareView readOnly={false} />);
  for (const record of runs) expect(container.textContent).toContain(record.revision);
});

it('reviewing a removed section never puts the run under an unrelated heading', () => {
  setState({ runs: [run('old', { sectionRef: 'billing#removed', sectionTitle: 'Removed terms' })] });
  openRun('old');
  const { container } = render(<Margin readOnly />);
  expect(container.querySelector('.margin-title')?.textContent).not.toBe('Terms');
});

it('a never-applied run does not claim that its changes have been staged', async () => {
  const change = { path: 'invoice.ts', status: 'modified' as const, added: 2, removed: 1, binary: false };
  const result = run('one', {
    outcome: { summary: 'Updated invoice.', commits: [], files: [change], specFiles: [], added: 2, removed: 1, headCommit: 'abc' },
  });
  setState({ runs: [result], runMode: 'execute' });
  render(<RunDetail run={result} readOnly={false} />);
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: /Changes/ })); });
  expect(screen.queryByText(/^Staged for you/)).not.toBeInTheDocument();
});

it('mounts a bounded window of a 10000 line log', async () => {
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!;
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() { return this.classList.contains('viewport') ? 480 : 26; },
  });
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return this.classList.contains('viewport') ? 480 : 26; },
  });
  try {
    const viewport = document.createElement('div');
    viewport.className = 'viewport';
    const active = run('long', { status: 'running', finishedAt: null });
    mocked(api.runEvents).mockResolvedValue(Array.from({ length: 10000 }, (_, seq) => ({ seq, kind: 'text', text: String(seq), at: active.createdAt })));
    await act(async () => { render(<RunDetail viewport={viewport} run={active} readOnly />); });
    const count = document.querySelectorAll('.log-line').length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(50);
    expect(document.querySelector('.log [data-index]')).toBeTruthy();
  } finally {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', client);
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
  }
});

it('releases a finished run while its open log keeps the tail until the final read', async () => {
  const active = run('release', { status: 'running', finishedAt: null });
  const finished = run(active.id);
  const line: RunEvent = { seq: 2, kind: 'text', text: 'Last live line', at: active.createdAt };
  let finish!: (events: RunEvent[]) => void;
  const final = new Promise<RunEvent[]>((resolve) => { finish = resolve; });
  mocked(api.runEvents).mockResolvedValueOnce([]).mockReturnValueOnce(final);
  setState({ runs: [active] });
  function Detail() {
    const record = useApp((s) => s.runs[0]);
    return <RunDetail run={record} readOnly />;
  }
  await act(async () => { render(<Detail />); });
  act(() => {
    for (const seq of [2, 2, 1]) handleServerEvent({ type: 'run-event', runId: active.id, event: { ...line, seq } });
  });
  expect(getState().liveEvents[active.id]).toEqual([line]);
  act(() => handleServerEvent({ type: 'run', run: finished }));
  expect(getState().liveEvents[active.id]).toBeUndefined();
  expect(screen.getByText(line.text)).toBeInTheDocument();
  await act(async () => finish([{ ...line, text: 'Final stored line' }]));
  expect(screen.getByText('Final stored line')).toBeInTheDocument();
  expect(screen.queryByText(line.text)).toBeNull();
});

it('ignores log events after a terminal run record', () => {
  const finished = run('ended');
  handleServerEvent({ type: 'run', run: finished });
  handleServerEvent({ type: 'run-event', runId: finished.id, event: { seq: 4, kind: 'text', text: 'late', at: finished.createdAt } });
  expect(getState().liveEvents[finished.id]).toBeUndefined();
});

it('shows a refresh failure above the last readable lines', async () => {
  const active = run('failed-read', { status: 'running', finishedAt: null });
  mocked(api.runEvents).mockResolvedValueOnce([{ seq: 1, kind: 'text', text: 'Still readable', at: active.createdAt }])
    .mockRejectedValueOnce(new Error('Storage offline'));
  await act(async () => { render(<RunDetail run={active} readOnly />); });
  await act(async () => setState((s) => ({ runsRead: s.runsRead + 1 })));
  expect(screen.getByText(/Storage offline/)).toBeInTheDocument();
  expect(screen.getByText('Still readable')).toBeInTheDocument();
});

it('keeps the detail idle through an unrelated usage heartbeat', async () => {
  const selected = run('selected');
  const other = run('other', { status: 'running', finishedAt: null });
  setState({ runs: [selected, other] });
  const rendered = vi.fn();
  await act(async () => {
    render(<Profiler id="detail" onRender={rendered}><RunDetail run={selected} readOnly /></Profiler>);
  });
  rendered.mockClear();
  act(() => handleServerEvent({ type: 'run', run: { ...other, usage: { ...other.usage, inputTokens: 500 } } }));
  expect(rendered).toHaveBeenCalledTimes(0);
});

it.each(['layout', 'wheel', 'reopen', 'drag', 'wheel interrupted'])('follows the active log according to reader intent after %s', async (action) => {
  const active = run('following', { status: 'running', finishedAt: null });
  const viewport = document.createElement('div');
  let height = 600;
  let top = 0;
  Object.defineProperties(viewport, {
    clientHeight: { value: 200 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(height - 200, value); } },
  });
  const line = (seq: number): RunEvent => ({ seq, kind: 'text', text: String(seq), at: active.createdAt });
  mocked(api.runEvents).mockResolvedValue([line(1)]);
  const frame = () => act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  document.body.append(viewport);
  await act(async () => { render(<RunDetail viewport={viewport} run={active} readOnly />, { container: viewport }); });
  await frame();
  expect(top).toBe(400);
  height = 700;
  fireEvent.scroll(viewport);
  const append = (seq: number) => act(() => handleServerEvent({ type: 'run-event', runId: active.id, event: line(seq) }));
  if (action === 'drag') fireEvent.pointerDown(viewport.querySelector('.log')!, { pointerId: 1 });
  if (action === 'wheel interrupted') fireEvent.wheel(viewport, { deltaY: -100 });
  append(2);
  await frame();
  expect(top).toBe(500);
  fireEvent.scroll(viewport);
  if (action === 'wheel' || action === 'reopen') fireEvent.wheel(viewport, { deltaY: -100 });
  viewport.scrollTop = 450;
  fireEvent.scroll(viewport);
  if (action === 'drag') fireEvent.pointerUp(document, { pointerId: 1 });
  height = 800;
  append(3);
  await frame();
  expect(top).toBe(action === 'layout' ? 600 : 450);
  if (action === 'reopen') {
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Log' })); });
    await frame();
    expect(top).toBe(600);
  }
});
