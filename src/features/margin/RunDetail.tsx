import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CornerDownRight, Download, FolderX, Square, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { FileChange, Run, RunEvent, shortRevision } from '../../core';
import { api } from '../../api/client';
import { applyRunCode, cancelRun, continueRun, deleteRun, openRun, removeRunWorktree, setVerdict } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatCost, formatDateTime, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { isActive, runDurationMs, runLabel } from '../../lib/runs';
import { Markdown } from '../document/Markdown';
import { DiffView } from '../runs/DiffView';
import { CopyButton, RunStatusBadge, TokenFigures, runDrift } from '../runs/RunBits';
import { Proposals } from './Proposals';

type DetailTab = 'summary' | 'changes' | 'proposals' | 'log' | 'context';

const END_REASON: Record<string, string> = {
  'agent-error': 'The agent reported an error.',
  cancelled: 'Cancelled before it finished.',
  timeout: 'Stopped because it ran past the time limit.',
  interrupted: 'The Sakuban server stopped while this run was in progress.',
  'spawn-failed': 'The agent could not be started.',
};

/** Re-renders once a second while a run is in progress, so durations keep counting. */
function useTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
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
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const toggle = (path: string) => {
    if (open === path) return setOpen(null);
    setOpen(path);
    if (diffs[path] !== undefined) return;
    api
      .runDiff(runId, { path, scope })
      .then((result) => setDiffs((d) => ({ ...d, [path]: result.diff })))
      .catch((e: Error) => setError(e.message));
  };

  if (files.length === 0) {
    return <p className="text-[12.5px] text-ink-3">{scope === 'spec' ? 'This run did not touch the specification.' : 'No files were changed.'}</p>;
  }
  return (
    <div className="space-y-1">
      {files.map((file) => (
        <div key={file.path}>
          <button type="button" className="menu-item !px-1.5" data-active={open === file.path} onClick={() => toggle(file.path)}>
            <span className="num min-w-0 flex-1 truncate text-[11.5px]" title={file.path}>
              {file.path}
            </span>
            <span className="num shrink-0 text-[11px]">
              {file.binary ? (
                <span className="text-ink-3">binary</span>
              ) : (
                <>
                  <span className="text-ok">+{file.added}</span> <span className="text-bad">−{file.removed}</span>
                </>
              )}
            </span>
            <span className="w-14 shrink-0 text-right text-[10.5px] text-ink-3">{file.status}</span>
          </button>
          {open === file.path && (
            <div className="mt-1">
              {diffs[file.path] === undefined ? (
                <p className="px-1.5 text-[12px] text-ink-3">{error ?? 'Loading the diff…'}</p>
              ) : (
                <DiffView diff={diffs[file.path]} hideFileNames />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Log({ run }: { run: Run }) {
  const live = useApp((s) => s.liveEvents[run.id]);
  const [stored, setStored] = useState<RunEvent[] | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setStored(null);
    api
      .runEvents(run.id)
      .then((events) => !cancelled && setStored(events))
      .catch(() => !cancelled && setStored([]));
    return () => {
      cancelled = true;
    };
  }, [run.id, run.status]);

  const events = useMemo(() => {
    const bySeq = new Map<number, RunEvent>();
    for (const event of stored ?? []) bySeq.set(event.seq, event);
    for (const event of live ?? []) bySeq.set(event.seq, event);
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }, [stored, live]);

  const active = isActive(run);
  useEffect(() => {
    if (active) end.current?.scrollIntoView({ block: 'nearest' });
  }, [events.length, active]);

  if (stored === null && events.length === 0) return <p className="text-[12.5px] text-ink-3">Loading the log…</p>;
  if (events.length === 0) return <p className="text-[12.5px] text-ink-3">{active ? 'Waiting for the agent…' : 'The agent produced no output.'}</p>;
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
      <div ref={end} />
    </div>
  );
}

function ContextText({ runId }: { runId: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setText(null);
    api
      .runContext(runId)
      .then((result) => !cancelled && setText(result.context))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [runId]);
  if (error) return <p className="text-[12.5px] text-bad">{error}</p>;
  if (text === null) return <p className="text-[12.5px] text-ink-3">Loading…</p>;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-ink-3">
        <span>Exactly what this run was given.</span>
        <CopyButton text={text} label="Copy the context" />
      </div>
      <pre className="mono-block">{text}</pre>
    </div>
  );
}

/** Everything about one run: what it cost, where it lives in git, what it said and what it changed. */
export function RunDetail({ run, readOnly }: { run: Run; readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const runs = useApp((s) => s.runs);
  const [tab, setTab] = useState<DetailTab>('summary');
  const [applying, setApplying] = useState(false);
  const branch = useApp((s) => s.git?.branch ?? null);
  const active = isActive(run);
  useTick(active);

  useEffect(() => setTab(isActive(run) ? 'log' : 'summary'), [run.id]);

  const drift = useMemo(() => runDrift(spec, run), [spec, run]);
  const section = spec.sectionByRef.get(run.sectionRef);
  const parent = run.parentRunId ? runs.find((r) => r.id === run.parentRunId) : undefined;
  const hasChild = runs.some((r) => r.parentRunId === run.id);
  const files = run.outcome?.files ?? [];
  const specFiles = run.outcome?.specFiles ?? [];
  const models = Object.entries(run.usage.byModel);
  const canContinue = !readOnly && !active && drift.kind === 'stale' && run.sessionId !== null && !run.worktreeRemoved && !hasChild;

  const tabs: Array<[DetailTab, string]> = [
    ['summary', 'Summary'],
    ['changes', files.length > 0 ? `Changes ${files.length}` : 'Changes'],
    // No count here: proposals are per section, and how many are left depends on the author's text.
    ...(specFiles.length > 0 ? ([['proposals', 'Proposals']] as Array<[DetailTab, string]>) : []),
    ['log', 'Log'],
    ['context', 'Context'],
  ];

  return (
    <div className="p-3">
      <button type="button" className="btn btn-quiet btn-sm -ml-1.5 mb-2" onClick={() => openRun(null)}>
        <ArrowLeft size={13} /> All runs
      </button>

      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[15px] font-semibold leading-snug text-ink">{runLabel(run)}</h3>
        <RunStatusBadge status={run.status} />
      </div>
      <p className="mt-0.5 text-[12px] text-ink-3">
        {run.scope === 'chain' ? 'Chain' : 'Slice'} · {formatDuration(runDurationMs(run))} · started {formatDateTime(run.startedAt ?? run.createdAt)}
        {run.resolvedModel && run.resolvedModel !== run.model ? ` · ran as ${run.resolvedModel}` : ''}
      </p>
      {(run.error || (run.endReason && END_REASON[run.endReason])) && (
        <p className="mt-2 rounded-md bg-code px-2.5 py-2 text-[12.5px] leading-snug text-bad">
          {run.error ?? END_REASON[run.endReason ?? '']}
        </p>
      )}

      <div className="card mt-3 p-3">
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
            <span className={`num min-w-0 flex-1 break-all text-[11.5px] ${run.worktreeRemoved ? 'text-ink-3 line-through' : ''}`}>{run.worktreePath}</span>
            {!run.worktreeRemoved && <CopyButton text={run.worktreePath} label="Copy the worktree path" />}
          </Row>
        )}
        {parent && (
          <Row label="Continues">
            <button type="button" className="wikilink text-left" onClick={() => openRun(parent.id)}>
              {runLabel(parent)}, {formatDateTime(parent.createdAt)}
            </button>
          </Row>
        )}
        {run.command.length > 0 && (
          <Row label="Command">
            <span className="num min-w-0 flex-1 break-all text-[11px] text-ink-2">{run.command.join(' ')}</span>
            <CopyButton text={run.command.join(' ')} label="Copy the command" />
          </Row>
        )}
      </dl>

      {!readOnly && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {active && (
            <button type="button" className="btn btn-sm" onClick={() => void cancelRun(run.id)}>
              <Square size={12} /> Stop
            </button>
          )}
          {canContinue && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              title="Carry on in the same worktree and session, giving the agent only what changed in the specification"
              onClick={() => void continueRun(run.id)}
            >
              <CornerDownRight size={12} /> Continue with spec changes
            </button>
          )}
          {!active && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                aria-pressed={run.verdict === 'adopted'}
                title="Record that you kept this run's work"
                onClick={() => void setVerdict(run.id, run.verdict === 'adopted' ? null : 'adopted')}
              >
                <ThumbsUp size={12} className={run.verdict === 'adopted' ? 'text-ok' : ''} /> Adopted
              </button>
              <button
                type="button"
                className="btn btn-sm"
                aria-pressed={run.verdict === 'rejected'}
                title="Record that you set this run's work aside"
                onClick={() => void setVerdict(run.id, run.verdict === 'rejected' ? null : 'rejected')}
              >
                <ThumbsDown size={12} className={run.verdict === 'rejected' ? 'text-bad' : ''} /> Rejected
              </button>
              {!run.worktreeRemoved && run.worktreePath && (
                <button
                  type="button"
                  className="btn btn-sm"
                  title="Delete the worktree folder. The branch and this record are kept."
                  onClick={() => {
                    if (window.confirm('Remove this run’s worktree folder? Its branch and record are kept.')) void removeRunWorktree(run.id);
                  }}
                >
                  <FolderX size={12} /> Remove worktree
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  if (window.confirm(`Delete this run? Its worktree, its branch ${run.branch ?? ''} and its record are removed. This cannot be undone.`)) {
                    void deleteRun(run.id);
                  }
                }}
              >
                <Trash2 size={12} /> Delete
              </button>
            </>
          )}
        </div>
      )}

      <div className="tabs -mx-3 mt-4 !px-3" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" className="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="pt-3">
        {tab === 'summary' &&
          (run.outcome?.summary ? (
            <Markdown text={run.outcome.summary} chapterKey={section?.chapterKey ?? ''} className="prose prose-ui" />
          ) : (
            <p className="text-[12.5px] text-ink-3">{active ? 'The agent has not finished yet. The log shows what it is doing.' : 'The agent left no closing summary.'}</p>
          ))}
        {tab === 'changes' && (
          <>
            {run.outcome && (
              <p className="mb-2 text-[12px] text-ink-3">
                {plural(run.outcome.commits.length, 'commit')} since <span className="num">{run.baseCommit?.slice(0, 7)}</span>,{' '}
                <span className="num text-ok">+{run.outcome.added}</span> <span className="num text-bad">−{run.outcome.removed}</span>
              </p>
            )}
            {!readOnly && !active && files.length > 0 && (
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`btn btn-sm ${run.appliedAt ? '' : 'btn-primary'}`}
                  disabled={applying}
                  title="Copies these changes into your own checkout and stages them. Nothing is committed, and nothing is changed unless every file applies."
                  onClick={() => {
                    setApplying(true);
                    void applyRunCode(run.id).finally(() => setApplying(false));
                  }}
                >
                  <Download size={12} /> {run.appliedAt ? 'Apply again' : `Apply to ${branch ?? 'my checkout'}`}
                </button>
                <span className="text-[11.5px] leading-snug text-ink-3">
                  {run.appliedAt ? `Applied and staged ${formatDateTime(run.appliedAt)}.` : 'Staged for you to review; not committed.'}
                </span>
              </div>
            )}
            {run.outcome ? <FileList runId={run.id} files={files} scope="code" /> : <p className="text-[12.5px] text-ink-3">Changes are measured when the run ends.</p>}
          </>
        )}
        {tab === 'proposals' && (
          <>
            <Proposals run={run} readOnly={readOnly} />
            <h4 className="mb-1 mt-4 border-t border-rule pt-3 text-[12px] text-ink-3">Files the run changed</h4>
            <FileList runId={run.id} files={specFiles} scope="spec" />
          </>
        )}
        {tab === 'log' && <Log run={run} />}
        {tab === 'context' && <ContextText runId={run.id} />}
      </div>
    </div>
  );
}
