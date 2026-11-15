import { api } from '../../api/client';
import { useResource } from '../../lib/useResource';
import { DiffView } from './DiffView';

/** The diff of one file of one run, read when it is first shown and dropped when another file is asked for. */
export function RunFileDiff({ runId, path, scope }: { runId: string; path: string; scope: 'code' | 'spec' }) {
  const diff = useResource(`${runId}\n${scope}\n${path}`, () => api.runDiff(runId, { path, scope }));
  if (diff.status === 'failed') return <p className="px-1.5 text-[12px] text-bad">{diff.error}</p>;
  if (diff.data === undefined) return <p className="px-1.5 text-[12px] text-ink-3">Loading the diff…</p>;
  return <DiffView diff={diff.data.diff} hideFileNames />;
}
