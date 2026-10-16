import { ActiveHighlightStyle, CardRole, CardStatus } from '../../../types';

export const HIGHLIGHT_STYLES: Record<
  ActiveHighlightStyle,
  {
    name: string;
    surfaceClasses: string;
    dotClass: string;
    pingClass: string;
    badgeBg: string;
    badgeText: string;
    breadcrumbActive: string;
  }
> = {
  blue: {
    name: 'Cobalt Blue',
    surfaceClasses:
      'is-selected-active-card bg-white dark:bg-zinc-900 border border-blue-400 dark:border-blue-500 border-l-[6px] border-l-blue-600 dark:border-l-blue-400 ring-2 ring-blue-500/80 dark:ring-blue-400/80 ring-offset-1 dark:ring-offset-zinc-950 shadow-md shadow-blue-900/10 dark:shadow-black/50 z-10 opacity-100',
    dotClass: 'bg-blue-600 dark:bg-blue-400',
    pingClass: 'bg-blue-400',
    badgeBg: 'bg-blue-100 dark:bg-blue-950/80 border border-blue-200 dark:border-blue-800',
    badgeText: 'text-blue-800 dark:text-blue-300',
    breadcrumbActive: 'font-semibold text-blue-900 dark:text-blue-200 bg-blue-100 dark:bg-blue-950/80 border border-blue-200 dark:border-blue-800',
  },
  emerald: {
    name: 'Emerald Mint',
    surfaceClasses:
      'is-selected-active-card bg-white dark:bg-zinc-900 border border-emerald-400 dark:border-emerald-500 border-l-[6px] border-l-emerald-600 dark:border-l-emerald-400 ring-2 ring-emerald-500/80 dark:ring-emerald-400/80 ring-offset-1 dark:ring-offset-zinc-950 shadow-md shadow-emerald-900/10 dark:shadow-black/50 z-10 opacity-100',
    dotClass: 'bg-emerald-600 dark:bg-emerald-400',
    pingClass: 'bg-emerald-400',
    badgeBg: 'bg-emerald-100 dark:bg-emerald-950/80 border border-emerald-200 dark:border-emerald-800',
    badgeText: 'text-emerald-800 dark:text-emerald-300',
    breadcrumbActive: 'font-semibold text-emerald-900 dark:text-emerald-200 bg-emerald-100 dark:bg-emerald-950/80 border border-emerald-200 dark:border-emerald-800',
  },
  violet: {
    name: 'Royal Violet',
    surfaceClasses:
      'is-selected-active-card bg-white dark:bg-zinc-900 border border-violet-400 dark:border-violet-500 border-l-[6px] border-l-violet-600 dark:border-l-violet-400 ring-2 ring-violet-500/80 dark:ring-violet-400/80 ring-offset-1 dark:ring-offset-zinc-950 shadow-md shadow-violet-900/10 dark:shadow-black/50 z-10 opacity-100',
    dotClass: 'bg-violet-600 dark:bg-violet-400',
    pingClass: 'bg-violet-400',
    badgeBg: 'bg-violet-100 dark:bg-violet-950/80 border border-violet-200 dark:border-violet-800',
    badgeText: 'text-violet-800 dark:text-violet-300',
    breadcrumbActive: 'font-semibold text-violet-900 dark:text-violet-200 bg-violet-100 dark:bg-violet-950/80 border border-violet-200 dark:border-violet-800',
  },
  amber: {
    name: 'Vivid Amber',
    surfaceClasses:
      'is-selected-active-card bg-white dark:bg-zinc-900 border border-amber-500 dark:border-amber-400 border-l-[6px] border-l-amber-600 dark:border-l-amber-400 ring-2 ring-amber-500 dark:ring-amber-400 ring-offset-1 dark:ring-offset-zinc-950 shadow-md shadow-amber-900/15 dark:shadow-black/50 z-10 opacity-100',
    dotClass: 'bg-amber-600 dark:bg-amber-400',
    pingClass: 'bg-amber-400',
    badgeBg: 'bg-amber-100 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700',
    badgeText: 'text-amber-800 dark:text-amber-300',
    breadcrumbActive: 'font-semibold text-amber-900 dark:text-amber-300 bg-amber-200/60 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700',
  },
};

export const STATUS_CONFIG: Record<CardStatus, { label: string; bg: string; text: string; dot: string }> = {
  draft: {
    label: 'Draft',
    bg: 'bg-stone-100 dark:bg-zinc-800',
    text: 'text-stone-600 dark:text-zinc-400',
    dot: 'bg-stone-400 dark:bg-zinc-500',
  },
  ready: {
    label: 'Ready',
    bg: 'bg-sky-50 dark:bg-sky-950/60',
    text: 'text-sky-700 dark:text-sky-300',
    dot: 'bg-sky-500',
  },
  'in-progress': {
    label: 'In Progress',
    bg: 'bg-amber-50 dark:bg-amber-950/60',
    text: 'text-amber-700 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  done: {
    label: 'Done',
    bg: 'bg-emerald-50 dark:bg-emerald-950/60',
    text: 'text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  blocked: {
    label: 'Blocked',
    bg: 'bg-rose-50 dark:bg-rose-950/60',
    text: 'text-rose-700 dark:text-rose-300',
    dot: 'bg-rose-500',
  },
};

export const ROLE_CONFIG: Record<CardRole, { label: string; bg: string; text: string }> = {
  context: {
    label: 'Context',
    bg: 'bg-purple-100 dark:bg-purple-950/60',
    text: 'text-purple-700 dark:text-purple-300',
  },
  spec: {
    label: 'Spec',
    bg: 'bg-blue-100 dark:bg-blue-950/60',
    text: 'text-blue-700 dark:text-blue-300',
  },
  task: {
    label: 'Task',
    bg: 'bg-emerald-100 dark:bg-emerald-950/60',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
  constraint: {
    label: 'Constraint',
    bg: 'bg-amber-100 dark:bg-amber-950/60',
    text: 'text-amber-800 dark:text-amber-300',
  },
};
