import { Run, RunEndReason, RunStatus, ScriptResult, SpecWorkspace, TokenCounts, compileContext, emptyTokenCounts } from '../core';

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function isActive(run: Run): boolean {
  return run.status === 'queued' || run.status === 'running';
}

export function runLabel(run: Run): string {
  return [run.agentLabel, run.model, run.effort].filter(Boolean).join(' · ');
}

export const ENDING_LABEL: Record<RunEndReason, string> = {
  completed: 'Completed',
  'agent-error': 'Agent error',
  'usage-limit': 'Usage limit',
  'sign-in': 'Signed out',
  'provider-error': 'Provider error',
  'setup-failed': 'Setup failed',
  cancelled: 'Cancelled',
  timeout: 'Time limit',
  interrupted: 'Interrupted',
  'spawn-failed': 'Could not start',
  'bring-out-failed': 'Work not brought out',
};

export function endingLabel(run: Run): string | null {
  if (run.status !== 'failed' || !run.endReason) return null;
  return ENDING_LABEL[run.endReason];
}

export function runDurationMs(run: Run, now = Date.now()): number | null {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const ended = run.agentExitedAt ?? run.finishedAt;
  const end = ended ? Date.parse(ended) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start);
}

export function scriptDurationMs(script: ScriptResult, now = Date.now()): number | null {
  const start = Date.parse(script.startedAt);
  const end = script.finishedAt ? Date.parse(script.finishedAt) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start);
}

export type CheckState = 'none' | 'running' | 'passed' | 'failed';

export function checkState(run: Run): CheckState {
  const check = run.check;
  if (!check) return 'none';
  if (check.finishedAt === null) return 'running';
  return check.passed ? 'passed' : 'failed';
}

export function canResume(run: Run, runs: Run[], stale: Staleness): boolean {
  if (run.status !== 'failed' && run.status !== 'cancelled') return false;
  if (run.endReason === 'setup-failed' || run.endReason === 'spawn-failed') return false;
  if (!run.startedAt || !run.sessionId) return false;
  if (run.sessionSaved === false) return false;
  if (!run.worktreePath || run.worktreeRemoved) return false;
  if (runs.some((r) => r.parentRunId === run.id)) return false;
  if (stale !== 'current') return false;
  return checkState(run) !== 'running';
}

export function sectionRunStatus(runs: readonly Run[]): RunStatus | null {
  if (runs.some((run) => run.status === 'running')) return 'running';
  if (runs.some((run) => run.status === 'queued')) return 'queued';
  return runs[0]?.status ?? null;
}

export function groupRunsByRef(runs: Run[]): Map<string, Run[]> {
  const groups = new Map<string, Run[]>();
  for (const run of [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const list = groups.get(run.sectionRef);
    if (list) list.push(run);
    else groups.set(run.sectionRef, [run]);
  }
  return groups;
}

const revisionCache = new WeakMap<SpecWorkspace, Map<string, string | null>>();

export function currentRevision(spec: SpecWorkspace, ref: string, scope: Run['scope']): string | null {
  let cache = revisionCache.get(spec);
  if (!cache) {
    cache = new Map();
    revisionCache.set(spec, cache);
  }
  const key = `${scope}\n${ref}`;
  if (!cache.has(key)) cache.set(key, compileContext(spec, ref, scope)?.revision ?? null);
  return cache.get(key) ?? null;
}

export type Staleness = 'current' | 'stale' | 'orphaned';

export function staleness(spec: SpecWorkspace, run: Run): Staleness {
  const revision = currentRevision(spec, run.sectionRef, run.scope);
  if (revision === null) return 'orphaned';
  return revision === run.revision ? 'current' : 'stale';
}

export function sumTokens(runs: Run[]): TokenCounts {
  const total = emptyTokenCounts();
  const keys = Object.keys(total) as Array<keyof TokenCounts>;
  for (const run of runs) {
    for (const key of keys) {
      const value = run.usage[key];
      if (value !== null && value !== undefined) total[key] = (total[key] ?? 0) + value;
    }
  }
  return total;
}
