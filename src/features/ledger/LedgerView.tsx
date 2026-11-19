import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Run, RunStatus, WorktreeInfo, splitRef } from '../../core';
import { api } from '../../api/client';
import { openRun } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatCost, formatDateTime, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { RUN_STATUS_LABEL, endingLabel, runDurationMs, runLabel, staleness, sumTokens } from '../../lib/runs';
import { Select, type SelectOption } from '../../ui/Select';
import { CheckWord, CopyButton, RunStatusBadge } from '../runs/RunBits';
import { Branches } from './Branches';

const STATUSES: RunStatus[] = ['running', 'queued', 'succeeded', 'failed', 'cancelled'];

type StatusFilter = RunStatus | 'all';

const STATUS_OPTIONS: SelectOption<StatusFilter>[] = [
  { value: 'all', label: 'Any status' },
  ...STATUSES.map((s) => ({ value: s, label: RUN_STATUS_LABEL[s] })),
];

/** Enter or Space on the row itself opens its run; keys pressed on a button inside it do not. */
function activateOn(open: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };
}

function Tokens({ value }: { value: number | null }) {
  return (
    <td className={`num is-num ${value === null ? 'text-ink-3' : ''}`} title={formatExact(value)}>
      {formatTokens(value)}
    </td>
  );
}

/**
 * Every run in the workspace as a table: which revision of which section, which model, which
 * branch and worktree, what it cost in tokens, and what it changed.
 */
export function LedgerView({ readOnly }: { readOnly: boolean }) {
  const runs = useApp((s) => s.runs);
  const spec = useApp((s) => s.spec);
  const available = useApp((s) => s.runsAvailable);
  const root = useApp((s) => s.info?.root ?? '');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [chapter, setChapter] = useState<string>('all');
  const [worktrees, setWorktrees] = useState<WorktreeInfo[] | null>(null);
  const [worktreeError, setWorktreeError] = useState<string | null>(null);

  const runCount = runs.length;
  const settled = runs.filter((r) => r.finishedAt !== null).length;
  useEffect(() => {
    let cancelled = false;
    api
      .worktrees()
      .then((list) => {
        if (cancelled) return;
        setWorktrees(list);
        setWorktreeError(null);
      })
      .catch((error: Error) => !cancelled && setWorktreeError(error.message));
    return () => {
      cancelled = true;
    };
  }, [runCount, settled]);

  const chapters = useMemo(() => [...new Set(runs.map((r) => splitRef(r.sectionRef).chapterKey))].sort(), [runs]);
  const chapterOptions = useMemo<SelectOption<string>[]>(
    () => [{ value: 'all', label: 'Any chapter' }, ...chapters.map((key) => ({ value: key, label: spec.chapterByKey.get(key)?.title ?? key }))],
    [chapters, spec]
  );
  const shown = useMemo(
    () =>
      runs
        .filter((r) => (status === 'all' || r.status === status) && (chapter === 'all' || splitRef(r.sectionRef).chapterKey === chapter))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [runs, status, chapter]
  );
  const totals = useMemo(() => sumTokens(shown), [shown]);
  const lines = shown.reduce((sum, r) => ({ added: sum.added + (r.outcome?.added ?? 0), removed: sum.removed + (r.outcome?.removed ?? 0) }), { added: 0, removed: 0 });
  const anyEstimate = shown.some((r) => r.usage.costUsd !== null && r.usage.costIsEstimate);

  return (
    <div className="ledger-view min-w-0 flex-1 overflow-auto">
      <div className="px-6 pb-20 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-serif text-[1.7rem] font-semibold leading-tight text-ink">Ledger</h1>
            <p className="mt-1 text-[13px] text-ink-2">
              Every run in this workspace. {runs.length === 0 ? 'Nothing has been run yet.' : `${plural(shown.length, 'run')} shown.`}
            </p>
          </div>
          <div className="flex gap-2">
            <Select label="Filter by status" value={status} onValueChange={setStatus} options={STATUS_OPTIONS} />
            <Select label="Filter by chapter" value={chapter} onValueChange={setChapter} options={chapterOptions} />
          </div>
        </div>

        {runs.length === 0 ? (
          <p className="mt-10 max-w-xl text-[13.5px] leading-relaxed text-ink-2">
            {available.available
              ? 'Select a section in the document and start a run from its margin. Each run is recorded here with its branch, its worktree and the tokens it used.'
              : (available.reason ?? 'Runs are not available in this workspace.')}
          </p>
        ) : (
          <div className="mt-5 overflow-x-auto">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Model</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th className="is-num">Time</th>
                  <th className="is-num">Input</th>
                  <th className="is-num">Output</th>
                  <th className="is-num">Cache read</th>
                  <th className="is-num">Cache write</th>
                  <th className="is-num">Cost</th>
                  <th className="is-num">Changed</th>
                  <th>Branch</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((run: Run) => {
                  const stale = staleness(spec, run);
                  const open = () => openRun(run.id);
                  return (
                    <tr key={run.id} tabIndex={0} onClick={open} onKeyDown={activateOn(open)}>
                      <td className="max-w-[16rem]">
                        <div className="truncate font-medium text-ink">{spec.sectionByRef.get(run.sectionRef)?.title ?? run.sectionTitle}</div>
                        <div className="num truncate text-[11px] text-ink-3" title={`${run.sectionRef}, revision ${run.revision}`}>
                          {run.scope} · {run.revision.slice(0, 8)}
                          {run.parentRunId ? ' · continuation' : ''}
                        </div>
                        {stale !== 'current' && (
                          <div className="text-[11px] text-warn">{stale === 'stale' ? 'spec changed since' : 'section no longer exists'}</div>
                        )}
                      </td>
                      <td className="max-w-[13rem] !whitespace-normal break-words">{runLabel(run)}</td>
                      <td>
                        <RunStatusBadge status={run.status} ending={endingLabel(run)} />
                        {/* Its own line, as the verdict below: beside the badge it ran into the status. */}
                        <div>
                          <CheckWord run={run} />
                        </div>
                        {run.verdict && <div className={`text-[11px] ${run.verdict === 'adopted' ? 'text-ok' : 'text-ink-3'}`}>{run.verdict}</div>}
                      </td>
                      <td className="text-ink-2">{formatDateTime(run.startedAt ?? run.createdAt)}</td>
                      <td className="num is-num text-ink-2">{formatDuration(runDurationMs(run))}</td>
                      <Tokens value={run.usage.inputTokens} />
                      <Tokens value={run.usage.outputTokens} />
                      <Tokens value={run.usage.cacheReadTokens} />
                      <Tokens value={run.usage.cacheWriteTokens} />
                      <td className="num is-num" title={run.usage.costIsEstimate ? 'At list price; not what a subscription was charged' : undefined}>
                        {formatCost(run.usage.costUsd)}
                        {run.usage.costUsd !== null && run.usage.costIsEstimate ? '*' : ''}
                      </td>
                      <td className="num is-num">
                        {run.outcome ? (
                          <>
                            <span className="text-ok">+{run.outcome.added}</span> <span className="text-bad">−{run.outcome.removed}</span>
                          </>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                      <td>
                        <div className="flex max-w-[13rem] items-center gap-1">
                          <span className="num truncate text-[11.5px]" title={run.worktreeRemoved ? `${run.branch} (worktree removed)` : (run.worktreePath ?? undefined)}>
                            {run.branch ?? '—'}
                          </span>
                          {run.branch && <CopyButton text={run.branch} label="Copy the branch name" />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={5}>Total of {plural(shown.length, 'run')}</td>
                  <Tokens value={totals.inputTokens} />
                  <Tokens value={totals.outputTokens} />
                  <Tokens value={totals.cacheReadTokens} />
                  <Tokens value={totals.cacheWriteTokens} />
                  <td className="num is-num">
                    {formatCost(totals.costUsd)}
                    {anyEstimate ? '*' : ''}
                  </td>
                  <td className="num is-num">
                    <span className="text-ok">+{lines.added}</span> <span className="text-bad">−{lines.removed}</span>
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
            {anyEstimate && (
              <p className="mt-2 text-[11.5px] text-ink-3">* Priced at list rates by the agent. On a subscription login this is not what you were charged.</p>
            )}
          </div>
        )}

        <h2 className="mt-12 font-serif text-[1.2rem] font-semibold text-ink">Worktrees on disk</h2>
        {worktreeError ? (
          <p className="mt-2 text-[13px] text-ink-3">The worktrees could not be listed: {worktreeError}</p>
        ) : worktrees === null ? (
          <p className="mt-2 text-[13px] text-ink-3">Reading worktrees…</p>
        ) : worktrees.length === 0 ? (
          <p className="mt-2 text-[13px] text-ink-3">None. This workspace is not a git repository.</p>
        ) : (
          <ul className="worktrees mt-3">
            {worktrees.map((tree) => {
              const run = tree.runId ? runs.find((r) => r.id === tree.runId) : undefined;
              const open = run ? () => openRun(run.id) : undefined;
              return (
                <li
                  key={tree.path}
                  className="ui-card worktree"
                  data-open={run ? 'true' : undefined}
                  tabIndex={run ? 0 : undefined}
                  onClick={open}
                  onKeyDown={open && activateOn(open)}
                >
                  <div className="flex items-start gap-1">
                    <span className="worktree-path">{tree.path}</span>
                    <CopyButton text={tree.path} label="Copy the path" />
                  </div>
                  <div className="worktree-meta">
                    <span className="num">{tree.branch ?? 'detached'}</span>
                    <span className="num">{tree.head?.slice(0, 7) ?? '—'}</span>
                    <span>
                      {tree.path === root
                        ? 'This workspace'
                        : run
                          ? `Run: ${runLabel(run)}`
                          : tree.runId
                            ? 'A run that was deleted'
                            : tree.isMain
                              ? 'The repository’s main checkout'
                              : 'Another checkout, not a Sakuban run'}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <Branches readOnly={readOnly} />
      </div>
    </div>
  );
}
