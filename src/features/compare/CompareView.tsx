import { useMemo, useState } from 'react';
import { ArrowLeft, ThumbsDown, ThumbsUp } from 'lucide-react';
import { FileChange, Run, TokenCounts, emptyTokenCounts, getSection, shortRevision } from '../../core';
import { openRun, setVerdict, setView, toggleCompare } from '../../store/actions';
import { useApp } from '../../store/store';
import { SpecProvider } from '../../store/specContext';
import { formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { endingLabel, isActive, runDurationMs, runLabel } from '../../lib/runs';
import { Button } from '../../ui/Button';
import { Segmented } from '../../ui/Segmented';
import { Select } from '../../ui/Select';
import { Meter } from '../../ui/Meter';
import { InlineMarkdown, Markdown } from '../document/Markdown';
import { RunFileDiff } from '../runs/RunFileDiff';
import { CheckWord, costLabel, FIGURES, LinesChanged, runDrift, RunStatusBadge } from '../runs/RunBits';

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

function TokenMeters({ usage, peak }: { usage: TokenCounts; peak: TokenCounts }) {
  return (
    <dl className="compare-counts">
      {FIGURES.map(({ key, label, hint }) => {
        const value = usage[key];
        const max = peak[key] ?? 0;
        return (
          <div key={key} className="compare-count" title={`${hint}: ${formatExact(value)}`}>
            <dt>{label}</dt>
            <dd className={value === null ? 'is-unknown' : ''}>{formatTokens(value)}</dd>
            {value !== null && max > 0 && <Meter label={`${label} tokens`} value={value} max={max} />}
          </div>
        );
      })}
    </dl>
  );
}

function FileDiff({ run, path, changed }: { run: Run; path: string; changed: boolean }) {
  if (!changed) return <p className="px-1 text-[12.5px] text-ink-3">This run did not change the file.</p>;
  return <RunFileDiff runId={run.id} path={path} scope="code" />;
}

function BetweenRuns({ runs, path }: { runs: Run[]; path: string | null }) {
  const [pair, setPair] = useState([runs[0].id, runs[1].id]);
  const selectedFrom = runs.find((run) => run.id === pair[0]);
  const selectedTo = runs.find((run) => run.id === pair[1]);
  const from = selectedFrom ?? runs.find((run) => run !== selectedTo)!;
  const to = selectedTo ?? runs.find((run) => run !== from)!;
  if (!selectedFrom || !selectedTo) setPair([from.id, to.id]);

  if (!path) return <p className="text-[12.5px] text-ink-3" style={{ gridColumn: '2 / -1', gridRow: 4 }}>No files to show.</p>;

  const labels = runs.map(runLabel);
  const options = labels.map((label, index) => ({
    value: runs[index].id,
    label: labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${index + 1} · ${label}`,
  }));

  function selector(label: string, selected: Run, other: Run, choose: (id: string) => void) {
    return (
      <div className="flex items-center gap-2">
        <span>{label}</span>
        <Select
          size="sm"
          label={label}
          value={selected.id}
          onValueChange={choose}
          options={options.filter((option) => option.value !== other.id)}
        />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2 text-[12.5px] text-ink-2" style={{ gridColumn: '2 / -1', gridRow: 4 }}>
      <div className="flex flex-wrap gap-4">
        {selector('From', from, to, (id) => setPair([id, to.id]))}
        {selector('To', to, from, (id) => setPair([from.id, id]))}
      </div>
      {from.baseCommit && to.baseCommit && from.baseCommit !== to.baseCommit && (
        <p className="text-warn">These runs started from different commits, so the difference includes changes made between those commits.</p>
      )}
      <div className="ui-label truncate" title={path}>{path}</div>
      {isActive(from) || isActive(to) ? (
        <p>Available once both runs have ended.</p>
      ) : (
        <RunFileDiff
          runId={to.id}
          against={from.id}
          path={path}
          scope="code"
          revision={`${from.outcome?.headCommit ?? ''}:${to.outcome?.headCommit ?? ''}`}
        />
      )}
    </div>
  );
}

export function CompareView({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const allRuns = useApp((s) => s.runs);
  const compareIds = useApp((s) => s.compareIds);
  const selectedRef = useApp((s) => s.selectedRef);
  const runMode = useApp((s) => s.runMode);
  const mayJudge = !readOnly && runMode === 'execute';
  const runs = useMemo(
    () => compareIds.map((id) => allRuns.find((r) => r.id === id)).filter((r): r is Run => r !== undefined),
    [compareIds, allRuns]
  );
  const mixedRevisions = new Set(runs.map((run) => run.revision)).size > 1;
  const files = useMemo(() => unionFiles(runs), [runs]);
  const peak = useMemo(() => peakTokens(runs), [runs]);
  const [mode, setMode] = useState<'each' | 'between'>('each');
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
            <Button onClick={() => setView('document')}>
              <ArrowLeft size={13} /> Back to the document
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const columns = `minmax(17rem, 23rem) repeat(${runs.length}, minmax(0, 1fr))`;
  const minWidth = `${19 + runs.length * 22}rem`;
  return (
    <SpecProvider spec={spec}>
      <div className="compare-view flex min-w-0 flex-1 flex-col">
        <div className="compare-bar flex items-center gap-3 px-4 py-2">
          <Button variant="quiet" size="sm" onClick={() => setView('document')}>
            <ArrowLeft size={13} /> Document
          </Button>
          <span className="text-[13px] text-ink-2">
            Comparing {plural(runs.length, 'run')}
            {section ? ' of ' : ''}
            {section && <span className="font-semibold text-ink">{section.title}</span>}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          <div className="grid gap-x-4 px-4 pb-16 pt-4" style={{ gridTemplateColumns: columns, minWidth }}>
            <div
              className="compare-pinned sticky left-0 top-4 z-10 flex max-h-[calc(100dvh-8.5rem)] flex-col self-start pr-4"
              style={{ gridRow: '1 / span 4', gridColumn: 1 }}
            >
              <div className="ui-label mb-2">The specification</div>
              {section && chapter ? (
                <div className="ui-card min-h-[8rem] shrink overflow-y-auto p-3">
                  <div className="font-serif text-[17px] font-semibold leading-snug text-ink">
                    <InlineMarkdown text={section.title} chapterKey={chapter.key} />
                  </div>
                  <Markdown text={section.body} chapterKey={chapter.key} className="prose prose-compact mt-2" />
                </div>
              ) : (
                <p className="text-[12.5px] text-ink-3">The section these runs implemented is no longer in the specification.</p>
              )}

              <div className="ui-label mb-1 mt-5">Files changed by any run</div>
              {files.length === 0 && <p className="text-[12.5px] text-ink-3">None of these runs changed a file.</p>}
              <div className="max-h-[38vh] shrink-0 overflow-y-auto">
                {files.map((file) => {
                  const active = file.path === activePath;
                  return (
                    <button key={file.path} type="button" className="compare-file" aria-pressed={active} onClick={() => setPath(file.path)}>
                      <span className="num min-w-0 flex-1 truncate text-[11.5px]" title={file.path}>
                        {file.path}
                      </span>
                      <span className="num shrink-0 text-[10.5px] text-ink-3" title="How many of the compared runs changed this file">
                        {Object.keys(file.byRun).length}/{runs.length}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {runs.map((run, index) => {
              const drift = runDrift(spec, run);
              return (
                <div key={`head:${run.id}`} className="ui-card min-w-0 p-3" style={{ gridRow: 1, gridColumn: index + 2 }}>
                  <div className="flex items-start justify-between gap-2">
                    <Button variant="quiet" className="compare-open" title="Open this run" onClick={() => openRun(run.id)}>
                      <span className="block truncate text-[14px] font-semibold text-ink">{runLabel(run)}</span>
                    </Button>
                    <RunStatusBadge status={run.status} ending={endingLabel(run)} />
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-3">
                    {run.scope === 'chain' ? 'Chain' : 'Slice'} · {formatDuration(runDurationMs(run))} · {costLabel(run)}
                    {run.usage.turns !== null ? ` · ${plural(run.usage.turns, 'turn')}` : ''} ·{' '}
                    <span className="num" title="The revision of the specification this run was given">
                      {shortRevision(run.revision)}
                    </span>
                    {mixedRevisions && <span className="text-warn"> · a different revision</span>}
                  </div>
                  <div className="mt-3">
                    <TokenMeters usage={run.usage} peak={peak} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-rule pt-2 text-[11.5px] text-ink-3">
                    {run.outcome ? (
                      <span className="num">
                        <LinesChanged added={run.outcome.added} removed={run.outcome.removed} /> in{' '}
                        {plural(run.outcome.files.length, 'file')}
                      </span>
                    ) : (
                      <span>Changes not measured yet</span>
                    )}
                    {drift.kind !== 'current' && <span className="text-warn" title={drift.text}>spec changed since</span>}
                    <CheckWord run={run} />
                  </div>
                  <div className="mt-2 flex gap-1.5">
                    {!mayJudge && run.verdict && (
                      <span className="inline-flex items-center gap-1 text-[12px] text-ink-2">
                        {run.verdict === 'adopted' ? <ThumbsUp size={12} className="text-ok" /> : <ThumbsDown size={12} className="text-bad" />}
                        {run.verdict === 'adopted' ? 'Adopted' : 'Rejected'}
                      </span>
                    )}
                    {mayJudge && (
                      <>
                        <Button
                          size="sm"
                          aria-pressed={run.verdict === 'adopted'}
                          onClick={() => void setVerdict(run.id, run.verdict === 'adopted' ? null : 'adopted')}
                        >
                          <ThumbsUp size={12} className={run.verdict === 'adopted' ? 'text-ok' : ''} /> Adopted
                        </Button>
                        <Button
                          size="sm"
                          aria-pressed={run.verdict === 'rejected'}
                          onClick={() => void setVerdict(run.id, run.verdict === 'rejected' ? null : 'rejected')}
                        >
                          <ThumbsDown size={12} className={run.verdict === 'rejected' ? 'text-bad' : ''} /> Rejected
                        </Button>
                      </>
                    )}
                    <Button variant="quiet" size="sm" className="ml-auto" title="Take this run out of the comparison" onClick={() => toggleCompare(run.id)}>
                      Remove
                    </Button>
                  </div>
                </div>
              );
            })}

            {runs.map((run, index) => (
              <div key={`summary:${run.id}`} className="min-w-0 pt-4" style={{ gridRow: 2, gridColumn: index + 2 }}>
                <div className="ui-label mb-1.5">What it says it did</div>
                {run.outcome?.summary ? (
                  <Markdown text={run.outcome.summary} chapterKey={section?.chapterKey ?? ''} className="prose prose-ui" />
                ) : (
                  <p className="text-[12.5px] text-ink-3">No closing summary.</p>
                )}
              </div>
            ))}

            <div className="flex gap-1.5 pb-2 pt-5" style={{ gridColumn: '2 / -1', gridRow: 3 }}>
              <Segmented<'each' | 'between'>
                size="sm"
                label="File comparison"
                value={mode}
                onValueChange={setMode}
                options={[
                  { value: 'each', label: 'Each run' },
                  { value: 'between', label: 'Between two runs' },
                ]}
              />
            </div>

            {mode === 'between' ? <BetweenRuns runs={runs} path={activePath} /> : runs.map((run, index) => (
              <div key={`diff:${run.id}`} className="min-w-0" style={{ gridRow: 4, gridColumn: index + 2 }}>
                <div className="ui-label mb-1.5 truncate" title={activePath ?? undefined}>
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
    </SpecProvider>
  );
}
