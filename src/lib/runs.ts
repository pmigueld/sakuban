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

/** `Claude Code · fable · high` */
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

/** Why a failed run failed, in a word or two; null for any other run. */
export function endingLabel(run: Run): string | null {
  if (run.status !== 'failed' || !run.endReason) return null;
  return ENDING_LABEL[run.endReason];
}

/**
 * How long the agent ran: from its start to when its process ended. Sakuban's own work after the
 * agent (committing, measuring, the check) is not part of it. While the process runs, it is `now`.
 */
export function runDurationMs(run: Run, now = Date.now()): number | null {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const ended = run.agentExitedAt ?? run.finishedAt;
  const end = ended ? Date.parse(ended) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start);
}

/** How long a setup or check command has run, or ran; null when it never started. */
export function scriptDurationMs(script: ScriptResult, now = Date.now()): number | null {
  const start = Date.parse(script.startedAt);
  const end = script.finishedAt ? Date.parse(script.finishedAt) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start);
}

export type CheckState = 'none' | 'running' | 'passed' | 'failed';

/** Whether the workspace's check has been run for this run, and how it went. */
export function checkState(run: Run): CheckState {
  const check = run.check;
  if (!check) return 'none';
  if (check.finishedAt === null) return 'running';
  return check.passed ? 'passed' : 'failed';
}

/**
 * Whether the author can pick a run up where it stopped. The server has the final say (it answers
 * 409 with the reason); this is what the interface offers.
 */
export function canResume(run: Run, runs: Run[], stale: Staleness): boolean {
  if (run.status !== 'failed' && run.status !== 'cancelled') return false;
  if (run.endReason === 'setup-failed' || run.endReason === 'spawn-failed') return false;
  if (!run.startedAt || !run.sessionId) return false;
  // An allocated session id is not a saved session: the agent may have stopped before writing one.
  if (run.sessionSaved === false) return false;
  if (!run.worktreePath || run.worktreeRemoved) return false;
  if (runs.some((r) => r.parentRunId === run.id)) return false;
  if (stale !== 'current') return false;
  return checkState(run) !== 'running';
}

/** Runs grouped by the section they target, newest first within each section. */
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

/** The revision a run of this section and scope would be given right now. Cached per workspace snapshot. */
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

/**
 * `stale`: the specification text this run was given has changed since.
 * `orphaned`: the section it targeted no longer exists under that ref.
 */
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
