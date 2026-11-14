import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ThumbsDown, ThumbsUp } from 'lucide-react';
import { FileChange, Run, TokenCounts, emptyTokenCounts, getSection } from '../../core';
import { api } from '../../api/client';
import { openRun, setVerdict, setView, toggleCompare } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatDuration, plural } from '../../lib/format';
import { runDurationMs, runLabel } from '../../lib/runs';
import { InlineMarkdown, Markdown } from '../document/Markdown';
import { DiffView } from '../runs/DiffView';
import { RunStatusBadge, TokenFigures, costLabel, runDrift } from '../runs/RunBits';

/** The largest value of each count among the runs, so their bars share one scale. */
export function peakTokens(runs: Run[]): TokenCounts {
  const peak = emptyTokenCounts();
  for (const run of runs) {
    for (const key of Object.keys(peak) as Array<keyof TokenCounts>) {
      const value = run.usage[key];
      if (value !== null && value > (peak[key] ?? 0)) peak[key] = value;
    }
  }
  return peak;
}

/** Every file changed by any of the runs, with each run's change to it. */
export function unionFiles(runs: Run[]): Array<{ path: string; byRun: Record<string, FileChange> }> {
  const files = new Map<string, Record<string, FileChange>>();
  for (const run of runs) {
    for (const file of run.outcome?.files ?? []) {
      const entry = files.get(file.path) ?? {};
      entry[run.id] = file;
      files.set(file.path, entry);
    }
  }
  return [...files.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([path, byRun]) => ({ path, byRun }));
}

function FileDiff({ run, path, changed }: { run: Run; path: string; changed: boolean }) {
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!changed) return;
    let cancelled = false;
    setDiff(null);
    setError(null);
    api
      .runDiff(run.id, { path, scope: 'code' })
      .then((result) => !cancelled && setDiff(result.diff))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [run.id, path, changed]);

  if (!changed) return <p className="px-1 text-[12.5px] text-ink-3">This run did not change the file.</p>;
  if (error) return <p className="px-1 text-[12.5px] text-bad">{error}</p>;
  if (diff === null) return <p className="px-1 text-[12.5px] text-ink-3">Loading the diff…</p>;
  return <DiffView diff={diff} hideFileNames />;
}

/**
 * Runs side by side, with the section's text pinned as the first column: the instruction on the
 * left, each model's answer to its right, and the same file readable across all of them.
 */
export function CompareView() {
  const spec = useApp((s) => s.spec);
  const allRuns = useApp((s) => s.runs);
  const compareIds = useApp((s) => s.compareIds);
  const selectedRef = useApp((s) => s.selectedRef);
  const runs = useMemo(
    () => compareIds.map((id) => allRuns.find((r) => r.id === id)).filter((r): r is Run => r !== undefined),
    [compareIds, allRuns]
  );
  const files = useMemo(() => unionFiles(runs), [runs]);
  const peak = useMemo(() => peakTokens(runs), [runs]);
  const [path, setPath] = useState<string | null>(null);
  const activePath = path !== null && files.some((f) => f.path === path) ? path : (files[0]?.path ?? null);

  const section = getSection(spec, selectedRef) ?? getSection(spec, runs[0]?.sectionRef);
  const chapter = section ? spec.chapterByKey.get(section.chapterKey) : undefined;

  if (runs.length < 2) {
    return (
      <div className="doc-scroll">
        <div className="mx-auto max-w-md px-6 py-24 text-center text-[13.5px] leading-relaxed text-ink-2">
          Tick two or more runs in a section's Runs tab to compare them here.
          <div className="mt-4">
            <button type="button" className="btn" onClick={() => setView('document')}>
              <ArrowLeft size={13} /> Back to the document
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Columns share the width evenly and wrap their text; a diff scrolls inside its own column. The
  // whole grid only scrolls sideways when there are more runs than fit at a readable width.
  const columns = `minmax(17rem, 23rem) repeat(${runs.length}, minmax(0, 1fr))`;
  const minWidth = `${19 + runs.length * 22}rem`;
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-page">
      <div className="flex items-center gap-3 border-b border-rule px-4 py-2">
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setView('document')}>
          <ArrowLeft size={13} /> Document
        </button>
        <span className="text-[13px] text-ink-2">
          Comparing {plural(runs.length, 'run')}
          {section ? ' of ' : ''}
          {section && <span className="font-semibold text-ink">{section.title}</span>}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid gap-x-4 px-4 pb-16 pt-4" style={{ gridTemplateColumns: columns, gridTemplateRows: 'auto auto auto', minWidth }}>
          {/* The instruction, pinned. */}
          <div className="sticky left-0 z-10 self-start bg-page pr-4" style={{ gridRow: '1 / span 3', gridColumn: 1 }}>
            <div className="label mb-2">The specification</div>
            {section && chapter ? (
              <div className="max-h-[42vh] overflow-y-auto rounded-lg border border-rule p-3">
                <div className="font-serif text-[17px] font-semibold leading-snug text-ink">
                  <InlineMarkdown text={section.title} chapterKey={chapter.key} />
                </div>
                <Markdown text={section.body} chapterKey={chapter.key} className="prose prose-compact mt-2" />
              </div>
            ) : (
              <p className="text-[12.5px] text-ink-3">The section these runs implemented is no longer in the specification.</p>
            )}

            <div className="label mb-1 mt-5">Files changed by any run</div>
            {files.length === 0 && <p className="text-[12.5px] text-ink-3">None of these runs changed a file.</p>}
            <div className="max-h-[38vh] overflow-y-auto">
              {files.map((file) => (
                <button key={file.path} type="button" className="menu-item !px-1.5" data-active={file.path === activePath} onClick={() => setPath(file.path)}>
                  <span className="num min-w-0 flex-1 truncate text-[11.5px]" title={file.path}>
                    {file.path}
                  </span>
                  <span className="num shrink-0 text-[10.5px] text-ink-3" title="How many of the compared runs changed this file">
                    {Object.keys(file.byRun).length}/{runs.length}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {runs.map((run, index) => {
            const drift = runDrift(spec, run);
            return (
              <div key={`head:${run.id}`} className="card min-w-0 p-3" style={{ gridRow: 1, gridColumn: index + 2 }}>
                <div className="flex items-start justify-between gap-2">
                  <button type="button" className="min-w-0 text-left" title="Open this run" onClick={() => openRun(run.id)}>
                    <span className="block truncate text-[14px] font-semibold text-ink">{runLabel(run)}</span>
                  </button>
                  <RunStatusBadge status={run.status} />
                </div>
                <div className="mt-0.5 text-[11.5px] text-ink-3">
                  {run.scope === 'chain' ? 'Chain' : 'Slice'} · {formatDuration(runDurationMs(run))} · {costLabel(run)}
                  {run.usage.turns !== null ? ` · ${plural(run.usage.turns, 'turn')}` : ''}
                </div>
                <div className="mt-3">
                  <TokenFigures usage={run.usage} peak={peak} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-rule pt-2 text-[11.5px] text-ink-3">
                  {run.outcome ? (
                    <span className="num">
                      <span className="text-ok">+{run.outcome.added}</span> <span className="text-bad">−{run.outcome.removed}</span> in{' '}
                      {plural(run.outcome.files.length, 'file')}
                    </span>
                  ) : (
                    <span>Changes not measured yet</span>
                  )}
                  {drift.kind !== 'current' && <span className="text-warn" title={drift.text}>spec changed since</span>}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={run.verdict === 'adopted'}
                    onClick={() => void setVerdict(run.id, run.verdict === 'adopted' ? null : 'adopted')}
                  >
                    <ThumbsUp size={12} className={run.verdict === 'adopted' ? 'text-ok' : ''} /> Adopted
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={run.verdict === 'rejected'}
                    onClick={() => void setVerdict(run.id, run.verdict === 'rejected' ? null : 'rejected')}
                  >
                    <ThumbsDown size={12} className={run.verdict === 'rejected' ? 'text-bad' : ''} /> Rejected
                  </button>
                  <button type="button" className="btn btn-quiet btn-sm ml-auto" title="Take this run out of the comparison" onClick={() => toggleCompare(run.id)}>
                    Remove
                  </button>
                </div>
              </div>
            );
          })}

          {runs.map((run, index) => (
            <div key={`summary:${run.id}`} className="min-w-0 pt-4" style={{ gridRow: 2, gridColumn: index + 2 }}>
              <div className="label mb-1.5">What it says it did</div>
              {run.outcome?.summary ? (
                <Markdown text={run.outcome.summary} chapterKey={section?.chapterKey ?? ''} className="prose prose-ui" />
              ) : (
                <p className="text-[12.5px] text-ink-3">No closing summary.</p>
              )}
            </div>
          ))}

          {runs.map((run, index) => (
            <div key={`diff:${run.id}`} className="min-w-0 pt-5" style={{ gridRow: 3, gridColumn: index + 2 }}>
              <div className="label mb-1.5 truncate" title={activePath ?? undefined}>
                {activePath ?? 'Changes'}
              </div>
              {activePath ? (
                <FileDiff run={run} path={activePath} changed={Boolean(files.find((f) => f.path === activePath)?.byRun[run.id])} />
              ) : (
                <p className="text-[12.5px] text-ink-3">No files to show.</p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
