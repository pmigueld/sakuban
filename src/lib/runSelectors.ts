import type { Run } from '../core';
import { checkState, endingLabel, isActive, runLabel } from './runs';

export interface RunBadgeData {
  count: number;
  active: boolean;
}

let badges = new Map<string, RunBadgeData>();
let badgeSource: Run[] | undefined;

export function runBadges(runs: Run[]) {
  if (badgeSource === runs) return badges;
  const next = new Map<string, RunBadgeData>();
  for (const run of runs) {
    const badge = next.get(run.sectionRef);
    if (badge) {
      badge.count++;
      badge.active ||= isActive(run);
    } else next.set(run.sectionRef, { count: 1, active: isActive(run) });
  }
  badgeSource = runs;
  if (next.size !== badges.size || !Array.from(next).every(([ref, badge]) => {
    const old = badges.get(ref);
    return old?.count === badge.count && old.active === badge.active;
  })) badges = next;
  return badges;
}

export type ActiveRun = Pick<Run, 'id' | 'sectionRef' | 'sectionTitle'> & { label: string };

let active: ActiveRun[] = [];
let activeSource: Run[] | undefined;

export function activeRunMenu(runs: Run[]) {
  if (activeSource === runs) return active;
  const next = runs.filter(isActive).map((run) => ({
    id: run.id, sectionRef: run.sectionRef, sectionTitle: run.sectionTitle, label: runLabel(run),
  }));
  activeSource = runs;
  if (next.length !== active.length || next.some((item, i) => {
    const old = active[i];
    return item.id !== old.id || item.sectionRef !== old.sectionRef || item.sectionTitle !== old.sectionTitle || item.label !== old.label;
  })) active = next;
  return active;
}

function rowSignature(run: Run) {
  const { usage, outcome } = run;
  return JSON.stringify([
    run.id, run.sectionRef, run.sectionTitle, runLabel(run), run.status, endingLabel(run), run.scope,
    run.createdAt, run.startedAt, run.agentExitedAt ?? run.finishedAt, run.parentRunId, run.continuation,
    checkState(run), run.revision, run.verdict, outcome?.added, outcome?.removed, outcome?.files.length,
    outcome?.specFiles.length, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens,
    usage.cacheWriteTokens, usage.costUsd, usage.costIsEstimate,
  ]);
}

export function sectionRunSelector(ref: string) {
  let source: Run[] | undefined;
  let previous: Run[] = [];
  return (runs: Run[]) => {
    if (runs === source) return previous;
    const next = runs.filter((run) => run.sectionRef === ref || run.coveredRefs.includes(ref));
    source = runs;
    if (next.length !== previous.length || next.some((run, i) =>
      run !== previous[i] && rowSignature(run) !== rowSignature(previous[i])
    )) previous = next;
    return previous;
  };
}
