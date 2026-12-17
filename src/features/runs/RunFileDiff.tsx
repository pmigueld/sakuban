import { api } from '../../api/client';
import { useResource } from '../../lib/useResource';
import { DiffView } from './DiffView';

interface RunFileDiffProps {
  runId: string;
  against?: string;
  path: string;
  scope: 'code' | 'spec';
  revision?: string;
}

export function RunFileDiff({ runId, path, scope, against, revision }: RunFileDiffProps) {
  const diff = useResource(
    `${against ?? ''}\n${runId}\n${scope}\n${path}`,
    () => api.runDiff(runId, { path, scope, against }),
    revision
  );
  if (diff.status === 'failed') return <p className="px-1.5 text-[12px] text-bad">{diff.error}</p>;
  if (diff.data === undefined) return <p className="px-1.5 text-[12px] text-ink-3">Loading the diff…</p>;
  if (against && !diff.data.diff) return <p className="px-1.5 text-[12px] text-ink-3">These two runs left this file the same.</p>;
  return <DiffView diff={diff.data.diff} hideFileNames />;
}
