import { CardRole, CardStatus } from '../../../types';

/** Display metadata for card statuses. Colors carry meaning, so they stay explicit. */
export const STATUS_META: Record<CardStatus, { label: string; dot: string; badge: string }> = {
  draft: {
    label: 'Draft',
    dot: 'bg-muted-foreground/50',
    badge: 'border-border bg-muted text-muted-foreground',
  },
  ready: {
    label: 'Ready',
    dot: 'bg-sky-500',
    badge: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  'in-progress': {
    label: 'In progress',
    dot: 'bg-amber-500',
    badge: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  done: {
    label: 'Done',
    dot: 'bg-emerald-500',
    badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  blocked: {
    label: 'Blocked',
    dot: 'bg-rose-500',
    badge: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
};

export const ROLE_META: Record<CardRole, { label: string; badge: string }> = {
  context: { label: 'Context', badge: 'border-slate-500/30 text-slate-600 dark:text-slate-300' },
  spec: { label: 'Spec', badge: 'border-indigo-500/30 text-indigo-700 dark:text-indigo-300' },
  task: { label: 'Task', badge: 'border-teal-500/30 text-teal-700 dark:text-teal-300' },
  constraint: { label: 'Constraint', badge: 'border-fuchsia-500/30 text-fuchsia-700 dark:text-fuchsia-300' },
};
