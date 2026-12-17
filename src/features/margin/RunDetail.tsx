import { useVirtualizer } from '@tanstack/react-virtual';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMachine } from '@xstate/react';
import { ArrowLeft, CornerDownRight, Download, FolderX, RotateCw, Square, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { FileChange, Run, RunEvent, ScriptResult, shortRevision } from '../../core';
import { api } from '../../api/client';
import { applyRunCode, bringOutAgain, cancelRun, continueRun, deleteRun, openRun, removeRunWorktree, resumeRun, setVerdict } from '../../store/actions';
import { useApp } from '../../store/store';
import { SpecProvider } from '../../store/specContext';
import { formatCost, formatDateTime, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { useResource } from '../../lib/useResource';
import { canResume, checkState, endingLabel, isActive, runDurationMs, runLabel, scriptDurationMs, staleness } from '../../lib/runs';
import { ISOLATION_EXPLAINED, ISOLATION_WORD, runIsolationMode, runIsolationName } from '../../lib/isolation';
import { Button } from '../../ui/Button';
import { confirm } from '../../ui/confirm';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../../ui/Tabs';
import { Markdown } from '../document/Markdown';
import { RunFileDiff } from '../runs/RunFileDiff';
import { CopyButton, LinesChanged, runDrift, RunStatusBadge, TokenFigures } from '../runs/RunBits';
import { bringOutMachine } from './bringOutMachine';
import { Proposals } from './Proposals';

type DetailTab = 'summary' | 'changes' | 'proposals' | 'log' | 'context';

const END_REASON: Record<string, string> = {
  'agent-error': 'The agent reported an error.',
  'usage-limit': 'Stopped by the account’s usage limit.',
  'sign-in': 'The agent is not signed in, or its sign-in was refused. Sign in again in the agent’s own tool.',
  'provider-error': 'The model provider failed.',
  'setup-failed': 'The setup command failed, so the agent was not started.',
  cancelled: 'Cancelled before it finished.',
  timeout: 'Stopped because it ran past the time limit.',
  interrupted: 'The Sakuban server stopped while this run was in progress.',
  'spawn-failed': 'The agent could not be started.',
};

function useTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
}

function Duration({ run }: { run: Run }) {
  useTick(isActive(run));
  return <>{formatDuration(runDurationMs(run))}</>;
}

function CommandRow({ command }: { command: string }) {
  const [whole, setWhole] = useState(false);
  return (
    <Row label="Command">
      <button
        type="button"
        className={`num min-w-0 flex-1 text-left text-[11px] text-ink-2 ${whole ? 'break-all' : 'truncate'}`}
        dir={whole ? undefined : 'rtl'}
        aria-expanded={whole}
        title={whole ? 'Show one line' : 'Show the whole command'}
        onClick={() => setWhole((open) => !open)}
      >
        <bdi>{command}</bdi>
      </button>
      <CopyButton text={command} label="Copy the command" />
    </Row>
  );
}

function ScriptRow({ label, script }: { label: string; script: ScriptResult }) {
  const [showOutput, setShowOutput] = useState(false);
  useTick(script.finishedAt === null);
  const duration = scriptDurationMs(script);
  const word =
    script.finishedAt === null
      ? { text: 'Running…', className: 'text-ink-3' }
      : script.passed
        ? { text: 'Passed', className: 'text-ok' }
        : {
            text: `Failed (${script.exitCode !== null ? `exit ${script.exitCode}` : (script.signal ?? 'no exit code')})`,
            className: 'text-bad',
          };
  return (
    <Row label={label}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
          <span className={word.className}>{word.text}</span>
          <span className="num text-ink-3">{formatDuration(duration)}</span>
          {script.error && <span className="text-bad">{script.error}</span>}
        </div>
        <div className="num break-all text-[11px] text-ink-2">{script.command.join(' ')}</div>
        <Button variant="quiet" size="sm" className="-ml-1.5" aria-expanded={showOutput} onClick={() => setShowOutput((open) => !open)}>
          Show output
        </Button>
        {showOutput && <pre className="ui-mono">{script.outputTail || 'The command printed nothing.'}</pre>}
      </div>
    </Row>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-1">
      <dt className="w-[5.5rem] shrink-0 pt-0.5 text-[11px] text-ink-3">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-start gap-1 text-[12.5px] text-ink">{children}</dd>
    </div>
  );
}

function FileList({ runId, files, scope }: { runId: string; files: FileChange[]; scope: 'code' | 'spec' }) {
  const [open, setOpen] = useState<string | null>(null);

  if (files.length === 0) {
    return <p className="text-[12.5px] text-ink-3">{scope === 'spec' ? 'This run did not touch the specification.' : 'No files were changed.'}</p>;
  }
  return (
    <div className="space-y-1">
      {files.map((file) => (
        <div key={file.path}>
          <button type="button" className="margin-row" data-active={open === file.path} onClick={() => setOpen(open === file.path ? null : file.path)}>
            <span className="num min-w-0 flex-1 truncate text-[11.5px]" title={file.path}>
              {file.path}
            </span>
            <span className="num shrink-0 text-[11px]">
              {file.binary ? (
                <span className="text-ink-3">binary</span>
              ) : (
                <>
                  <LinesChanged added={file.added} removed={file.removed} />
                </>
              )}
            </span>
            <span className="w-14 shrink-0 text-right text-[10.5px] text-ink-3">{file.status}</span>
          </button>
          {open === file.path && (
            <div className="mt-1">
              <RunFileDiff runId={runId} path={file.path} scope={scope} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const LogLine = memo(function LogLine({ event }: { event: RunEvent }) {
  return (
    <div className="log-line" data-kind={event.kind} data-error={event.isError ?? false}>
      <span className="log-kind">{event.kind === 'tool' ? (event.tool ?? 'tool') : event.kind === 'tool-result' ? 'result' : event.kind}</span>
      <span className="log-text" title={event.detail}>
        {event.text}
      </span>
    </div>
  );
});

export function mergeLog(stored: RunEvent[] = [], live: RunEvent[] = []) {
  const overlap: RunEvent[] = [];
  let fromStored = 0;
  let fromLive = 0;
  const last = stored.at(-1)?.seq ?? -Infinity;
  return () => {
    while (fromLive < live.length && live[fromLive].seq <= last) {
      const event = live[fromLive++];
      while (stored[fromStored]?.seq < event.seq) overlap.push(stored[fromStored++]);
      if (stored[fromStored]?.seq === event.seq) fromStored++;
      overlap.push(event);
    }
    const prefix = overlap.length;
    const storedStart = fromStored;
    const boundary = prefix + stored.length - storedStart;
    const liveStart = fromLive;
    return {
      length: boundary + live.length - liveStart,
      at: (index: number) => index < prefix ? overlap[index] : index < boundary ? stored[storedStart + index - prefix] : live[liveStart + index - boundary],
    };
  };
}

function Log({ run, viewport }: { run: Run; viewport: HTMLDivElement | null }) {
  const live = useApp((s) => s.liveEvents[run.id]);
  useApp((s) => s.liveEvents[run.id]?.length);
  const reads = useApp((s) => s.runsRead);
  const active = isActive(run);
  const stored = useResource(run.id, async () => ({ lines: await api.runEvents(run.id), active }), `${run.status}:${reads}`);
  const [previous, setPrevious] = useState(live);
  const tail = live ?? (!active && stored.data?.active !== false ? previous : undefined);
  if (previous !== tail) setPrevious(tail);
  const merge = useMemo(() => mergeLog(stored.data?.lines, tail), [stored.data, tail]);
  const events = merge();
  const list = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const populated = events.length > 0;
  useLayoutEffect(() => {
    const element = list.current;
    if (!viewport || !element) return;
    const measure = () => setScrollMargin(element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    return () => observer.disconnect();
  }, [viewport, populated, stored.status]);
  const following = useRef(active);
  const rows = useVirtualizer({
    count: events.length,
    getScrollElement: () => viewport,
    scrollMargin,
    estimateSize: () => 26,
    overscan: 5,
    initialRect: { width: 400, height: 480 },
  });
  const height = rows.getTotalSize();
  const frame = useRef<number | null>(null);
  const written = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!viewport) return;
    written.current = null;
    let previousTop = viewport.scrollTop;
    let intent = false;
    const pointers = new Set<number>();
    const mark = () => { intent = true; };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) mark();
      else intent = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.shiftKey && event.key === ' ')) mark();
    };
    const onPointer = (event: PointerEvent) => { pointers.add(event.pointerId); };
    const release = (event: PointerEvent) => { pointers.delete(event.pointerId); };
    const onScroll = () => {
      const top = viewport.scrollTop;
      const last = written.current ?? previousTop;
      const ownScroll = top === written.current;
      written.current = null;
      previousTop = top;
      if (ownScroll) return;
      if (viewport.scrollHeight - viewport.clientHeight - top <= 2) following.current = true;
      else if ((intent || pointers.size > 0) && top < last) following.current = false;
      intent = false;
    };
    viewport.addEventListener('wheel', onWheel, { passive: true });
    viewport.addEventListener('touchmove', mark, { passive: true });
    viewport.addEventListener('keydown', onKey);
    viewport.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    viewport.addEventListener('scroll', onScroll);
    return () => {
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('touchmove', mark);
      viewport.removeEventListener('keydown', onKey);
      viewport.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      viewport.removeEventListener('scroll', onScroll);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [viewport]);
  useEffect(() => {
    if (!following.current || !viewport || !populated || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!following.current) return;
      viewport.scrollTop = viewport.scrollHeight;
      written.current = viewport.scrollTop;
    });
  }, [viewport, height, events.length, populated, scrollMargin]);

  if (stored.status === 'loading' && events.length === 0) return <p className="text-[12.5px] text-ink-3">Loading the log…</p>;
  if (stored.status === 'failed' && events.length === 0) {
    return <p className="text-[12.5px] text-bad">The log could not be read: {stored.error}</p>;
  }
  if (events.length === 0) return <p className="text-[12.5px] text-ink-3">{active ? 'Waiting for the agent…' : 'The agent produced no output.'}</p>;
  const visible = rows.getVirtualItems();
  return (
    <>
      {stored.status === 'failed' && <p className="text-[12.5px] text-bad">The log could not be read: {stored.error}</p>}
      <div className="log relative" ref={list} style={{ height }}>
        {visible.map(({ index, start }) => (
          <div key={events.at(index).seq} data-index={index} ref={rows.measureElement} className="absolute left-0 top-0 w-full" style={{ transform: `translateY(${start - scrollMargin}px)` }}>
            <LogLine event={events.at(index)} />
          </div>
        ))}
      </div>
    </>
  );
}

function ContextText({ runId }: { runId: string }) {
  const context = useResource(runId, () => api.runContext(runId));
  if (context.status === 'failed') return <p className="text-[12.5px] text-bad">{context.error}</p>;
  if (context.data === undefined) return <p className="text-[12.5px] text-ink-3">Loading…</p>;
  const text = context.data.context;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-ink-3">
        <span>Exactly what this run was given.</span>
        <CopyButton text={text} label="Copy the context" />
      </div>
      <pre className="ui-mono">{text}</pre>
    </div>
  );
}

export function RunDetail({ run, readOnly, viewport = null }: { run: Run; readOnly: boolean; viewport?: HTMLDivElement | null }) {
  const spec = useApp((s) => s.spec);
  const runMode = useApp((s) => s.runMode);
  const mayChange = !readOnly && runMode === 'execute';
  const [tab, setTab] = useState<DetailTab>('summary');
  const [applying, setApplying] = useState(false);
  const branch = useApp((s) => s.git?.branch ?? null);
  const active = isActive(run);
  const checkRunning = checkState(run) === 'running';
  const busy = active || checkRunning;

  const latestBringOut = useRef<() => Promise<boolean>>(async () => false);
  latestBringOut.current = () => bringOutAgain(run.id);
  const [bringOut, sendBringOut] = useMachine(bringOutMachine, { input: { bring: () => latestBringOut.current() } });
  const bringingOut = bringOut.matches('bringingOut');
  useEffect(() => sendBringOut({ type: 'RESET' }), [run.id, sendBringOut]);

  useEffect(() => setTab(isActive(run) ? 'log' : 'summary'), [run.id]);

  const drift = useMemo(() => runDrift(spec, run), [spec, run]);
  const isolationMode = runIsolationMode(run.isolation);
  const isolationName = runIsolationName(run.isolation);
  const isolationNote = run.isolation?.mode === 'container' ? `Docker volume, image ${run.isolation.image}` : 'Docker Sandbox';
  const section = spec.sectionByRef.get(run.sectionRef);
  const parent = useApp((s) => run.parentRunId ? s.runs.find((r) => r.id === run.parentRunId) : undefined);
  const hasChild = useApp((s) => s.runs.some((r) => r.parentRunId === run.id));
  const placeHolder = useApp((s) => s.runs.some((r) => r.parentRunId === run.id && (isActive(r) || r.startedAt !== null)));
  const files = run.outcome?.files ?? [];
  const specFiles = run.outcome?.specFiles ?? [];
  const models = Object.entries(run.usage.byModel);
  const stale = staleness(spec, run);
  const canContinue =
    mayChange &&
    !busy &&
    !bringingOut &&
    drift.kind === 'stale' &&
    run.startedAt !== null &&
    run.endReason !== 'setup-failed' &&
    run.endReason !== 'spawn-failed' &&
    run.sessionId !== null &&
    run.sessionSaved !== false &&
    !run.worktreeRemoved &&
    !hasChild;
  const showResume = useApp((s) => mayChange && !bringingOut && canResume(run, s.runs, stale));

  const tabs: Array<[DetailTab, string]> = [
    ['summary', 'Summary'],
    ['changes', files.length > 0 ? `Changes ${files.length}` : 'Changes'],
    ...(specFiles.length > 0 ? ([['proposals', 'Proposals']] as Array<[DetailTab, string]>) : []),
    ['log', 'Log'],
    ['context', 'Context'],
  ];

  return (
    <SpecProvider spec={spec}>
      <div className="p-3">
        <Button variant="quiet" size="sm" className="-ml-1.5 mb-2" onClick={() => openRun(null)}>
          <ArrowLeft size={13} /> All runs
        </Button>

        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[15px] font-semibold leading-snug text-ink">{runLabel(run)}</h3>
          <RunStatusBadge status={run.status} ending={endingLabel(run)} />
        </div>
        <p className="mt-0.5 text-[12px] text-ink-3">
          {run.scope === 'chain' ? 'Chain' : 'Slice'} · <Duration run={run} /> · started {formatDateTime(run.startedAt ?? run.createdAt)}
          {run.resolvedModel && run.resolvedModel !== run.model ? ` · ran as ${run.resolvedModel}` : ''}
        </p>
        {(run.error || (run.endReason && END_REASON[run.endReason])) && (
          <p className="run-note mt-2 text-[12.5px] leading-snug text-bad">{run.error ?? END_REASON[run.endReason ?? '']}</p>
        )}
        {run.endReason === 'usage-limit' && (
          <p className="mt-1 text-[12.5px] leading-snug text-ink-2">
            {run.resetsAt ? `The limit resets ${formatDateTime(run.resetsAt)}.` : 'The agent did not say when the limit resets.'}
          </p>
        )}
        {mayChange && run.endReason === 'bring-out-failed' && run.isolation && run.agentEnding && !placeHolder && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={bringOut.matches('failed') ? 'default' : 'primary'}
              disabled={bringingOut}
              title="Reads the work out of its container or sandbox again, keeping what it left there. The run’s own ending comes back when the work does."
              onClick={() => sendBringOut({ type: 'BRING_OUT' })}
            >
              <Download size={12} />{' '}
              {bringingOut ? 'Bringing the work out…' : bringOut.matches('failed') ? 'Try bringing it out again' : 'Bring the work out again'}
            </Button>
            {bringOut.matches('failed') && bringOut.context.error && (
              <span className="text-[11.5px] leading-snug text-bad">{bringOut.context.error}</span>
            )}
          </div>
        )}

        <div className="ui-card mt-3 p-3">
          <TokenFigures usage={run.usage} />
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 border-t border-rule pt-2 text-[11.5px] text-ink-3">
            <span title={run.usage.costIsEstimate ? 'Priced at list rates. On a subscription this is not what you were charged.' : 'As reported by the agent'}>
              Cost <span className="num text-ink">{formatCost(run.usage.costUsd)}</span>
              {run.usage.costUsd !== null && run.usage.costIsEstimate ? ' at list price' : ''}
            </span>
            <span>
              Turns <span className="num text-ink">{run.usage.turns ?? '—'}</span>
            </span>
            {run.usage.reasoningTokens !== null && (
              <span title={`Reasoning tokens: ${formatExact(run.usage.reasoningTokens)}`}>
                Reasoning <span className="num text-ink">{formatTokens(run.usage.reasoningTokens)}</span>
              </span>
            )}
            {!run.usage.complete && <span className="text-warn">{active ? 'counting…' : 'final totals not reported'}</span>}
          </div>
          {models.length > 1 && (
            <div className="mt-2 space-y-0.5 border-t border-rule pt-2">
              {models.map(([model, counts]) => (
                <div key={model} className="num flex justify-between gap-2 text-[11px] text-ink-2">
                  <span className="truncate">{model}</span>
                  <span className="shrink-0">
                    in {formatTokens(counts.inputTokens)} · out {formatTokens(counts.outputTokens)} · cache {formatTokens(counts.cacheReadTokens)}/
                    {formatTokens(counts.cacheWriteTokens)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <dl className="mt-3">
          <Row label="Section">
            <span className="min-w-0 truncate">{section?.title ?? run.sectionTitle}</span>
          </Row>
          <Row label="Revision">
            <span className="min-w-0">
              <span className="num">{shortRevision(run.revision)}</span>
              <span className={`ml-2 text-[12px] ${drift.kind === 'current' ? 'text-ink-3' : 'text-warn'}`}>{drift.text}</span>
            </span>
          </Row>
          <Row label="Started from">
            <span className="num min-w-0 truncate">
              {run.startBranch ?? 'detached'} @ {run.startCommit?.slice(0, 7) ?? '—'}
            </span>
          </Row>
          {run.branch && (
            <Row label="Branch">
              <span className="num min-w-0 flex-1 truncate" title={run.branch}>
                {run.branch}
              </span>
              <CopyButton text={run.branch} label="Copy the branch name" />
            </Row>
          )}
          {run.worktreePath && (
            <Row label="Worktree">
              <span
                className={`num min-w-0 flex-1 truncate text-left text-[11.5px] ${run.worktreeRemoved ? 'text-ink-3 line-through' : ''}`}
                dir="rtl"
                title={run.worktreePath}
              >
                <bdi>{run.worktreePath}</bdi>
              </span>
              {!run.worktreeRemoved && <CopyButton text={run.worktreePath} label="Copy the worktree path" />}
            </Row>
          )}
          <Row label="Isolation">
            <span className="shrink-0" title={ISOLATION_EXPLAINED[isolationMode]}>
              {ISOLATION_WORD[isolationMode]}
            </span>
            {isolationName && (
              <>
                <span className="num min-w-0 flex-1 truncate text-[11.5px] text-ink-2" title={isolationNote}>
                  {isolationName}
                </span>
                <CopyButton text={isolationName} label={isolationMode === 'container' ? 'Copy the volume name' : 'Copy the sandbox name'} />
              </>
            )}
          </Row>
          {parent && (
            <Row label={run.continuation === 'resume' ? 'Resumes' : 'Continues'}>
              <button type="button" className="wikilink text-left" onClick={() => openRun(parent.id)}>
                {runLabel(parent)}, {formatDateTime(parent.createdAt)}
              </button>
            </Row>
          )}
          {run.command.length > 0 && (
            <CommandRow command={run.command.join(' ')} />
          )}
          {run.setup && <ScriptRow label="Setup" script={run.setup} />}
          {run.check && <ScriptRow label="Check" script={run.check} />}
        </dl>

        {mayChange && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {busy && (
              <Button size="sm" onClick={() => void cancelRun(run.id)}>
                <Square size={12} /> Stop
              </Button>
            )}
            {showResume && (
              <Button
                variant="primary"
                size="sm"
                title="Pick up where it stopped, in the same worktree and session. The specification has not changed."
                onClick={() => void resumeRun(run.id)}
              >
                <RotateCw size={12} /> Resume
              </Button>
            )}
            {canContinue && (
              <Button
                variant="primary"
                size="sm"
                title="Carry on in the same worktree and session, giving the agent only what changed in the specification"
                onClick={() => void continueRun(run.id)}
              >
                <CornerDownRight size={12} /> Continue with spec changes
              </Button>
            )}
            {!busy && (
              <>
                <Button
                  size="sm"
                  aria-pressed={run.verdict === 'adopted'}
                  title="Record that you kept this run's work"
                  onClick={() => void setVerdict(run.id, run.verdict === 'adopted' ? null : 'adopted')}
                >
                  <ThumbsUp size={12} className={run.verdict === 'adopted' ? 'text-ok' : ''} /> Adopted
                </Button>
                <Button
                  size="sm"
                  aria-pressed={run.verdict === 'rejected'}
                  title="Record that you set this run's work aside"
                  onClick={() => void setVerdict(run.id, run.verdict === 'rejected' ? null : 'rejected')}
                >
                  <ThumbsDown size={12} className={run.verdict === 'rejected' ? 'text-bad' : ''} /> Rejected
                </Button>
                {!run.worktreeRemoved && run.worktreePath && (
                  <Button
                    size="sm"
                    title="Delete the worktree folder. The branch and this record are kept."
                    onClick={async () => {
                      const ok = await confirm({
                        title: 'Remove this run’s worktree?',
                        body: 'The folder is removed. Its branch and record are kept.',
                        confirmLabel: 'Remove worktree',
                      });
                      if (ok) void removeRunWorktree(run.id);
                    }}
                  >
                    <FolderX size={12} /> Remove worktree
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    const ok = await confirm({
                      title: 'Delete this run?',
                      body: `Its worktree, its branch${run.branch ? ` ${run.branch}` : ''} and its record are removed; this cannot be undone.`,
                      confirmLabel: 'Delete run',
                      danger: true,
                    });
                    if (ok) void deleteRun(run.id);
                  }}
                >
                  <Trash2 size={12} /> Delete
                </Button>
              </>
            )}
          </div>
        )}

        <Tabs value={tab} onValueChange={(next) => next && setTab(next as DetailTab)} className="mt-4">
          <TabsList aria-label="Run" className="run-tabs">
            {tabs.map(([id, label]) => (
              <TabsTab key={id} value={id}>
                {label}
              </TabsTab>
            ))}
          </TabsList>

          <TabsPanel value="summary" className="pt-3">
            {run.outcome?.summary ? (
              <Markdown text={run.outcome.summary} chapterKey={section?.chapterKey ?? ''} className="prose prose-ui" />
            ) : (
              <p className="text-[12.5px] text-ink-3">{active ? 'The agent has not finished yet. The log shows what it is doing.' : 'The agent left no closing summary.'}</p>
            )}
          </TabsPanel>
          <TabsPanel value="changes" className="pt-3">
            {run.outcome && (
              <p className="mb-2 text-[12px] text-ink-3">
                {plural(run.outcome.commits.length, 'commit')} since <span className="num">{run.baseCommit?.slice(0, 7)}</span>,{' '}
                <span className="num">
                  <LinesChanged added={run.outcome.added} removed={run.outcome.removed} />
                </span>
              </p>
            )}
            {mayChange && !busy && files.length > 0 && (
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={run.appliedAt ? 'default' : 'primary'}
                  disabled={applying}
                  title="Copies these changes into your own checkout and stages them. Nothing is committed, and nothing is changed unless every file applies."
                  onClick={() => {
                    setApplying(true);
                    void applyRunCode(run.id).finally(() => setApplying(false));
                  }}
                >
                  <Download size={12} /> {run.appliedAt ? 'Apply again' : `Apply to ${branch ?? 'my checkout'}`}
                </Button>
                <span className="text-[11.5px] leading-snug text-ink-3">
                  {run.appliedAt ? `Applied and staged ${formatDateTime(run.appliedAt)}.` : 'Stages them in your checkout to review. Nothing is committed.'}
                </span>
              </div>
            )}
            {run.outcome ? <FileList runId={run.id} files={files} scope="code" /> : <p className="text-[12.5px] text-ink-3">Changes are measured when the run ends.</p>}
          </TabsPanel>
          {specFiles.length > 0 && (
            <TabsPanel value="proposals" className="pt-3">
              <Proposals run={run} readOnly={!mayChange} />
              <h4 className="mb-1 mt-4 border-t border-rule pt-3 text-[12px] text-ink-3">Files the run changed</h4>
              <FileList runId={run.id} files={specFiles} scope="spec" />
            </TabsPanel>
          )}
          <TabsPanel value="log" className="pt-3">
            {tab === 'log' && <Log viewport={viewport} key={run.id} run={run} />}
          </TabsPanel>
          <TabsPanel value="context" className="pt-3">
            <ContextText runId={run.id} />
          </TabsPanel>
        </Tabs>
      </div>
    </SpecProvider>
  );
}
