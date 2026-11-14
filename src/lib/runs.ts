import { Run, RunStatus, SpecWorkspace, TokenCounts, compileContext, emptyTokenCounts } from '../core';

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

export function runDurationMs(run: Run, now = Date.now()): number | null {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const end = run.finishedAt ? Date.parse(run.finishedAt) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(0, end - start);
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
