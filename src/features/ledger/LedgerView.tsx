import { useEffect, useMemo, useState } from 'react';
import { Run, RunStatus, WorktreeInfo, splitRef } from '../../core';
import { api } from '../../api/client';
import { openRun } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatCost, formatDateTime, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { RUN_STATUS_LABEL, runDurationMs, runLabel, staleness, sumTokens } from '../../lib/runs';
import { CopyButton, RunStatusBadge } from '../runs/RunBits';

const STATUSES: RunStatus[] = ['running', 'queued', 'succeeded', 'failed', 'cancelled'];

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
export function LedgerView() {
  const runs = useApp((s) => s.runs);
  const spec = useApp((s) => s.spec);
  const available = useApp((s) => s.runsAvailable);
  const root = useApp((s) => s.info?.root ?? '');
  const [status, setStatus] = useState<RunStatus | ''>('');
  const [chapter, setChapter] = useState('');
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
  const shown = useMemo(
    () =>
      runs
        .filter((r) => (!status || r.status === status) && (!chapter || splitRef(r.sectionRef).chapterKey === chapter))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [runs, status, chapter]
  );
  const totals = useMemo(() => sumTokens(shown), [shown]);
  const lines = shown.reduce((sum, r) => ({ added: sum.added + (r.outcome?.added ?? 0), removed: sum.removed + (r.outcome?.removed ?? 0) }), { added: 0, removed: 0 });
  const anyEstimate = shown.some((r) => r.usage.costUsd !== null && r.usage.costIsEstimate);

  return (
    <div className="min-w-0 flex-1 overflow-auto bg-page">
      <div className="px-6 pb-20 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-serif text-[1.7rem] font-semibold leading-tight text-ink">Ledger</h1>
            <p className="mt-1 text-[13px] text-ink-2">
              Every run in this workspace. {runs.length === 0 ? 'Nothing has been run yet.' : `${plural(shown.length, 'run')} shown.`}
            </p>
          </div>
          <div className="flex gap-2">
            <select className="field !w-auto" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as RunStatus | '')}>
              <option value="">Any status</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {RUN_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select className="field !w-auto" aria-label="Filter by chapter" value={chapter} onChange={(e) => setChapter(e.target.value)}>
              <option value="">Any chapter</option>
              {chapters.map((key) => (
                <option key={key} value={key}>
                  {spec.chapterByKey.get(key)?.title ?? key}
                </option>
              ))}
            </select>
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
                  return (
                    <tr key={run.id} onClick={() => openRun(run.id)}>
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
                        <RunStatusBadge status={run.status} />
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
          <div className="mt-3 overflow-x-auto">
          <table className="ledger">
            <thead>
              <tr>
                <th>Path</th>
                <th>Branch</th>
                <th>Commit</th>
                <th>Belongs to</th>
              </tr>
            </thead>
            <tbody>
              {worktrees.map((tree) => {
                const run = tree.runId ? runs.find((r) => r.id === tree.runId) : undefined;
                return (
                  <tr key={tree.path} onClick={() => run && openRun(run.id)} className={run ? '' : '!cursor-default'}>
                    <td className="!whitespace-normal">
                      <div className="flex items-start gap-1">
                        <span className="num break-all text-[11.5px]">{tree.path}</span>
                        <CopyButton text={tree.path} label="Copy the path" />
                      </div>
                    </td>
                    <td className="num text-[11.5px]">{tree.branch ?? 'detached'}</td>
                    <td className="num text-[11.5px] text-ink-2">{tree.head?.slice(0, 7) ?? '—'}</td>
                    <td className="text-ink-2">
                      {tree.path === root
                        ? 'This workspace'
                        : run
                          ? `Run: ${runLabel(run)}`
                          : tree.runId
                            ? 'A run that was deleted'
                            : tree.isMain
                              ? 'The repository’s main checkout'
                              : 'Another checkout, not a Sakuban run'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
}
