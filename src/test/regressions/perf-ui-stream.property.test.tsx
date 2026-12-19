import { Profiler } from 'react';
import { buildWorkspace, compileContext } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { Contents } from '../../features/contents/Contents';
import { runDrift } from '../../features/runs/RunBits';
import { activeRunMenu, runBadges, sectionRunSelector } from '../../lib/runSelectors';
import fc from 'fast-check';
import { mock, vi } from 'bun:test';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Run, RunEvent, RunStatus, hashText, type SpecFileData } from '../../core';
import { DocumentView } from '../../features/document/DocumentView';
import { mergeLog, RunDetail } from '../../features/margin/RunDetail';
import { RunsTab } from '../../features/margin/RunsTab';
import { CheckWord, LinesChanged, RunStatusBadge, TokenLine, costLabel } from '../../features/runs/RunBits';
import { formatAgo, formatDuration, plural } from '../../lib/format';
import { endingLabel, groupRunsByRef, isActive, runDurationMs, runLabel, sectionRunStatus, staleness } from '../../lib/runs';
import { getState, resetState, setFiles, setState } from '../../store/store';
import { Checkbox } from '../../ui/Checkbox';

const real = { ...(await import('../../api/client')) };
mock.module('../../api/client', () => {
  const never = () => new Promise<never>(() => {});
  return {
    ...real,
    api: {
      ...real.api,
      runEvents: vi.fn(never),
      runContext: vi.fn(never),
      runs: vi.fn(never),
      workspace: vi.fn(never),
      agents: vi.fn(never),
    },
    subscribeToServer: vi.fn(() => () => {}),
  };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

function runOf(index: number, sectionRef: string, status: RunStatus): Run {
  const created = Date.parse('2026-11-01T09:00:00Z') - index * 60_000;
  return {
    id: `run-${index}`,
    sectionRef,
    sectionTitle: `Section ${index}`,
    scope: index % 2 === 0 ? 'chain' : 'slice',
    coveredRefs: [],
    agentId: 'agent',
    agentLabel: 'Agent',
    agentVersion: null,
    model: 'model',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: `revision-${index}`,
    contextChars: 10,
    contextTokensEstimate: 3,
    contextParts: [],
    status,
    endReason: null,
    createdAt: new Date(created).toISOString(),
    startedAt: new Date(created + 5_000).toISOString(),
    finishedAt: status === 'running' || status === 'queued' ? null : new Date(created + 65_000).toISOString(),
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: `run/${index}`,
    worktreePath: null,
    worktreeRemoved: false,
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      costUsd: 0.25,
      turns: 3,
      byModel: {},
      complete: true,
      costIsEstimate: false,
    },
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
  };
}

function eventsOf(count: number, from = 0): RunEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: from + index,
    at: new Date(Date.parse('2026-11-01T09:00:00Z') + (from + index) * 1000).toISOString(),
    kind: index % 3 === 0 ? ('tool' as const) : index % 5 === 0 ? ('tool-result' as const) : ('text' as const),
    tool: 'Read',
    text: `line ${from + index}`,
    detail: index % 2 === 0 ? 'spec/01.md:3' : undefined,
  }));
}

function eventsAt(seqs: number[]): RunEvent[] {
  return [...seqs]
    .sort((a, b) => a - b)
    .map((seq, index) => ({
      seq,
      at: new Date(Date.parse('2026-11-01T09:00:00Z') + seq * 1000).toISOString(),
      kind: index % 3 === 0 ? ('tool' as const) : index % 5 === 0 ? ('tool-result' as const) : ('text' as const),
      tool: 'Read',
      text: `line ${seq}`,
      detail: index % 2 === 0 ? 'spec/01.md:3' : undefined,
    }));
}

function ReferenceLogLines({ events }: { events: RunEvent[] }) {
  return (
    <div className="log">
      {events.map((event) => (
        <div key={event.seq} className="log-line" data-kind={event.kind} data-error={event.isError ?? false}>
          <span className="log-kind">{event.kind === 'tool' ? (event.tool ?? 'tool') : event.kind === 'tool-result' ? 'result' : event.kind}</span>
          <span className="log-text" title={event.detail}>
            {event.text}
          </span>
        </div>
      ))}
      <div />
    </div>
  );
}

function normalized(html: string): string {
  return html
    .replace(/ui-sdk-[A-Za-z0-9_-]+/g, 'ui-sdk-generated')
    .replace(/\s+/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
}

function timed(html: string): string {
  return normalized(html)
    .replace(/\d+ (min|h|d) ago/g, 'TIME')
    .replace(/just now/g, 'TIME')
    .replace(/\d+[smh]( \d+[ms])?/g, 'SPAN')
    .replace(/\d+ files?/g, 'FILES');
}

function ReferenceRunRow({ run, spec, ticked, covering }: { run: Run; spec: ReturnType<typeof getState>['spec']; ticked: boolean; covering?: string }) {
  const stale = staleness(spec, run);
  const duration = runDurationMs(run);
  const files = run.outcome?.files.length ?? 0;
  return (
    <div className="run-row" data-ticked={ticked}>
      <div className="flex items-start gap-2">
        <Checkbox checked={ticked} onCheckedChange={() => {}} className="mt-1 shrink-0">
          <span className="sr-only">Compare {runLabel(run)}</span>
        </Checkbox>
        <button type="button" className="min-w-0 flex-1 text-left">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-ink">{runLabel(run)}</span>
            <RunStatusBadge status={run.status} ending={endingLabel(run)} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3">
            <span>{run.scope === 'chain' ? 'Chain' : 'Slice'}</span>
            <span>{formatDuration(duration)}</span>
            <span>{formatAgo(run.createdAt)}</span>
            {run.parentRunId && <span>{run.continuation === 'resume' ? 'resumed' : 'continuation'}</span>}
            <CheckWord run={run} />
            {covering && <span>from {covering}</span>}
          </div>
          <div className="mt-1.5">
            <TokenLine usage={run.usage} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-3">
            {run.outcome && (
              <span className="num">
                <LinesChanged added={run.outcome.added} removed={run.outcome.removed} /> in {plural(files, 'file')}
              </span>
            )}
            {run.outcome && run.outcome.specFiles.length > 0 && <span>proposes spec changes</span>}
            {run.usage.costUsd !== null && <span className="num">{costLabel(run)}</span>}
            {stale === 'stale' && !isActive(run) && <span className="text-warn">spec changed since</span>}
            {run.verdict && <span className={run.verdict === 'adopted' ? 'text-ok' : 'text-ink-3'}>{run.verdict}</span>}
          </div>
        </button>
      </div>
    </div>
  );
}

function referenceRowHtml(run: Run, ticked: boolean): string {
  const host = document.createElement('div');
  const view = render(<ReferenceRunRow run={run} spec={getState().spec} ticked={ticked} />, { container: host });
  const html = timed(view.container.innerHTML);
  view.unmount();
  return html;
}

const FILES = [file('01-run.md', ['# One', '', '## A', '', 'A words.', '', '## B', '', 'B words.'].join('\n'))];

afterEach(cleanup);

describe('a run line, a run row and the document dots say what they said, however the data arrived (perf item 4)', () => {
  it('renders the log lines the same as the reference log for generated event sequences', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 20 }), { minLength: 1, maxLength: 8 }), (seqs) => {
        resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
        setFiles(FILES);
        const events = eventsAt([...new Set(seqs)]);
        const run = runOf(1, '01-run#a', 'running');
        act(() => setState({ runs: [run], openRunId: run.id }));
        const view = render(<RunDetail run={run} readOnly={false} />);
        act(() => fireEvent.click(screen.getByRole('tab', { name: 'Log' })));
        act(() => setState({ liveEvents: { [run.id]: events } }));
        const lines = view.container.querySelector('.log');
        const expected = render(<ReferenceLogLines events={events} />, { container: document.createElement('div') });
        const markup = (node: Element) => Array.from(node.querySelectorAll('.log-line'), (line) => line.outerHTML);
        expect(markup(lines!)).toEqual(markup(expected.container));
        expected.unmount();
        view.unmount();
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('renders the runs tab rows the same as the reference row for generated runs and an arrival', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('running', 'queued', 'succeeded', 'failed'), { minLength: 1, maxLength: 6 }), (statuses) => {
        resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
        setFiles(FILES);
        const runs = statuses.map((status, index) => runOf(index, '01-run#a', status as RunStatus));
        setState({ runs });
        const section = getState().spec.sectionByRef.get('01-run#a');
        if (!section) throw new Error('no section');
        const view = render(<RunsTab section={section} readOnly={false} />);
        const byNewest = (list: Run[]) => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const rowsHtml = () => [...view.container.querySelectorAll<HTMLElement>('.run-row')].map((row) => timed(row.outerHTML));
        expect(rowsHtml()).toEqual(byNewest(runs).map((run) => referenceRowHtml(run, false)));
        const arrived = { ...runOf(99, '01-run#a', 'succeeded'), createdAt: '2026-11-02T12:00:00.000Z' };
        act(() => setState({ runs: [arrived, ...getState().runs] }));
        expect(rowsHtml()).toEqual(byNewest([arrived, ...runs]).map((run) => referenceRowHtml(run, false)));
        view.unmount();
      }),
      { numRuns: 3 }
    );
  }, 30_000);

  it('keeps the document dots equal to the runs it is given, including through an arrival', () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    setFiles(FILES);
    const runs = [
      runOf(1, '01-run#a', 'running'),
      runOf(2, '01-run#a', 'succeeded'),
      runOf(3, '01-run#b', 'failed'),
      runOf(4, '01-run#a', 'queued'),
    ];
    setState({ runs });
    const view = render(<DocumentView readOnly={false} />);
    const expected = (ref: string) => {
      const group = groupRunsByRef(getState().runs).get(ref) ?? [];
      return { count: group.length, status: sectionRunStatus(group) };
    };
    for (const section of getState().spec.sections) {
      const want = expected(section.ref);
      const button = view.container.querySelector<HTMLElement>(`[data-ref="${section.ref}"] .sec-runs`);
      if (want.count === 0 || want.status === null) {
        expect(button).toBeNull();
        continue;
      }
      expect(button).not.toBeNull();
      expect(button?.title).toBe(`${plural(want.count, 'run')}, ${want.status.toLowerCase()}. Show this section's runs.`);
      expect(button?.querySelector('.ui-dot')?.getAttribute('data-run')).toBe(want.status);
      expect(button?.textContent).toBe(`${plural(want.count, 'run')} · ${want.status.toLowerCase()}`);
    }
    act(() => setState({ runs: [runOf(5, '01-run#b', 'succeeded'), ...getState().runs] }));
    for (const section of getState().spec.sections) {
      const want = expected(section.ref);
      const button = view.container.querySelector<HTMLElement>(`[data-ref="${section.ref}"] .sec-runs`);
      expect(button?.querySelector('.ui-dot')?.getAttribute('data-run') ?? null).toBe(want.status ?? null);
    }
    view.unmount();
  });
});

it('merges ordered log deliveries like a map and sort across gaps and repeated sequence numbers', () => {
  const seqs = fc.array(fc.nat(40));
  fc.assert(fc.property(seqs, seqs, (history, deliveries) => {
    const stored = eventsAt([...new Set(history)]);
    const live: RunEvent[] = [];
    const merge = mergeLog(stored, live);
    const bySeq = new Map<number, RunEvent>();
    for (const event of stored) bySeq.set(event.seq, event);
    for (const event of eventsAt(deliveries)) {
      const line = { ...eventsAt([event.seq])[0], text: 'live ' + event.seq };
      bySeq.set(line.seq, line);
      if ((live.at(-1)?.seq ?? -1) < line.seq) live.push(line);
      const result = merge();
      expect(Array.from({ length: result.length }, (_, i) => result.at(i))).toEqual([...bySeq.values()].sort((a, b) => a.seq - b.seq));
    }
  }));
});

describe('perf(ui): skip unrelated run heartbeats', () => {
  const ref = '01-run#a';
  const lists = fc.array(fc.record({
    section: fc.constantFrom(ref, 'other', 'third'),
    status: fc.constantFrom<RunStatus>('running', 'queued', 'succeeded', 'failed', 'cancelled'),
    covers: fc.boolean(),
  })).map((items) => items.map(({ section, status, covers }, index) => ({
    ...runOf(index, section, status), coveredRefs: covers ? [ref] : [],
  })));

  it('keeps badges and active menu stable until counts, activity or menu items change', () => {
    fc.assert(fc.property(lists, fc.nat(), fc.string(), (runs, tokens, stamp) => {
      const badges = runBadges(runs);
      const menu = activeRunMenu(runs);
      const tick = runs.map((r) => ({ ...r, createdAt: stamp, startedAt: stamp, usage: { ...r.usage, inputTokens: tokens } }));
      expect(runBadges(tick)).toBe(badges);
      expect(activeRunMenu(tick)).toBe(menu);
      const next = [...tick, runOf(runs.length, ref, 'running')];
      expect(runBadges(next)).not.toBe(badges);
      expect(activeRunMenu(next)).not.toBe(menu);
      for (const list of [runs, next]) {
        expect(runBadges(list)).toEqual(new Map([...groupRunsByRef(list)].map(([key, group]) =>
          [key, { count: group.length, active: group.some(isActive) }])));
        expect(activeRunMenu(list)).toEqual(list.filter(isActive).map((r) =>
          ({ id: r.id, sectionRef: r.sectionRef, sectionTitle: r.sectionTitle, label: runLabel(r) })));
      }
    }));
  });

  it('updates tokens and status only for direct and covering runs', () => {
    fc.assert(fc.property(lists, fc.nat(), fc.string(), (runs, tokens, stamp) => {
      const select = sectionRunSelector(ref);
      const shown = select(runs);
      const relevant = (r: Run) => r.sectionRef === ref || r.coveredRefs.includes(ref);
      expect(shown).toEqual(runs.filter(relevant));
      const tick = runs.map((r) => ({
        ...r, resetsAt: stamp, usage: { ...r.usage, turns: tokens, inputTokens: relevant(r) ? 1000 : tokens },
      }));
      expect(select(tick)).toBe(shown);
      for (const changes of [{ status: 'running' as const }, { status: 'failed' as const }]) {
        const next = runs.map((r) => ({ ...r, ...changes, usage: { ...r.usage, inputTokens: tokens + 1001 } }));
        const old = select(runs);
        if (shown.length) expect(select(next)).not.toBe(old);
        expect(select(next)).toEqual(next.filter(relevant));
      }
    }));
  });

  it('matches fresh context revisions across sections, scopes and replacement specs', () => {
    fc.assert(fc.property(fc.string(), (body) => {
      for (const spec of [buildWorkspace(FILES), buildWorkspace([file('01-run.md', '# Run\n\n## A\n\n' + body)])]) {
        for (const section of [...spec.sections.map((s) => s.ref), 'missing']) {
          for (const scope of ['slice', 'chain'] as const) {
            const context = compileContext(spec, section, scope);
            const run = { ...runOf(0, section, 'running'), scope };
            expect(runDrift(spec, run).kind).toBe(context ? 'stale' : 'orphaned');
            if (context) expect(runDrift(spec, { ...run, revision: context.revision }).kind).toBe('current');
          }
        }
      }
    }), { numRuns: 20 });
  });

  for (const View of [Contents, ColumnsView]) {
    it(View.name + ' commits nothing on a usage heartbeat', () => {
      const run = runOf(0, ref, 'running');
      resetState({ phase: 'ready', runs: [run], contentsOpen: true, layout: 'columns' });
      setFiles(FILES);
      let commits = 0;
      render(<Profiler id="view" onRender={() => { commits++; }}><View readOnly={false} /></Profiler>);
      expect(commits).toBeGreaterThan(0);
      commits = 0;
      act(() => setState({ runs: [{ ...run, usage: { ...run.usage, inputTokens: 9999 } }] }));
      expect(commits).toBe(0);
      act(() => setState({ runs: [{ ...run, status: 'failed' }] }));
      expect(commits).toBeGreaterThan(0);
    });
  }
});
