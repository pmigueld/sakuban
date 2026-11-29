import { useSyncExternalStore } from 'react';
import type { EditSessionActor } from './editSessionMachine';
import { clearHistory } from './history';
import {
  AgentInfo,
  GitState,
  IncomingEntry,
  ProposalDecision,
  Run,
  RunEvent,
  RunMode,
  RunScope,
  RunsAvailability,
  SpecFileData,
  SpecWorkspace,
  buildWorkspace,
  computeBacklinks,
} from '../core';

export type View = 'document' | 'compare';
export type Layout = 'page' | 'columns';
export type MarginTab = 'runs' | 'context' | 'history' | 'links';

interface Notice {
  id: number;
  kind: 'error' | 'info';
  text: string;
}

type RunRecord = { status: 'pending' } | { status: 'read' } | { status: 'unread'; reason: string };

export type EditSession =
  | { what: 'section' | 'firstCard'; actor: EditSessionActor }
  | { what: 'chapter'; baseHash: string; actor: EditSessionActor };

type AgentDiscovery =
  | { status: 'loading' | 'empty' }
  | { status: 'failed'; reason: string }
  | { status: 'ready'; agents: AgentInfo[] };

export interface AppState {
  phase: 'loading' | 'ready' | 'error';
  error: string | null;
  connected: boolean;
  info: { name: string; root: string; specDir: string } | null;
  files: SpecFileData[];
  spec: SpecWorkspace;
  backlinks: Map<string, string[]>;
  git: GitState | null;
  runs: Run[];
  runsRead: number;
  runRecord: RunRecord;
  incoming: IncomingEntry[] | null;
  incomingDecisions: Record<string, Record<string, ProposalDecision>>;
  agentDiscovery: AgentDiscovery;
  runsAvailable: RunsAvailability;
  runMode: RunMode;
  liveEvents: Record<string, RunEvent[]>;

  view: View;
  layout: Layout;
  selectedRef: string | null;
  scrollNonce: number;
  viewRef: string | null;
  editingRef: string | null;
  editSession: EditSession | null;
  rawChapterKey: string | null;
  contentsOpen: boolean;
  marginOpen: boolean;
  marginTab: MarginTab;
  scope: RunScope;
  contextHighlight: boolean;
  openRunId: string | null;
  compareIds: string[];
  switcherOpen: boolean;
  shortcutSheetOpen: boolean;
  notices: Notice[];
}

const EMPTY_SPEC = buildWorkspace([]);

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === 'true';
  } catch {
    return fallback;
  }
}

function wideEnough(px: number): boolean {
  return typeof window === 'undefined' || window.innerWidth >= px;
}

function readLayout(): Layout {
  try {
    return localStorage.getItem('sakuban_layout') === 'page' ? 'page' : 'columns';
  } catch {
    return 'columns';
  }
}

export const initialState: AppState = {
  phase: 'loading',
  error: null,
  connected: false,
  info: null,
  files: [],
  spec: EMPTY_SPEC,
  backlinks: new Map(),
  git: null,
  runs: [],
  runsRead: 0,
  runRecord: { status: 'pending' },
  incoming: null,
  incomingDecisions: {},
  agentDiscovery: { status: 'loading' },
  runsAvailable: { available: false, reason: null },
  runMode: 'read-only',
  liveEvents: {},

  view: 'document',
  layout: readLayout(),
  selectedRef: null,
  scrollNonce: 0,
  viewRef: null,
  editingRef: null,
  editSession: null,
  rawChapterKey: null,
  contentsOpen: wideEnough(860) && readFlag('sakuban_contents_open', true),
  marginOpen: wideEnough(1140) && readFlag('sakuban_margin_open', true),
  marginTab: 'runs',
  scope: 'slice',
  contextHighlight: false,
  openRunId: null,
  compareIds: [],
  switcherOpen: false,
  shortcutSheetOpen: false,
  notices: [],
};

type Listener = () => void;
let state: AppState = initialState;
const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState> | ((current: AppState) => Partial<AppState>)): void {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function setFiles(files: SpecFileData[], renamedRefs?: ReadonlyMap<string, string>): void {
  const spec = buildWorkspace(files, state.spec);
  function retainedRef(ref: string | null): string | null {
    if (!ref) return null;
    const next = renamedRefs?.get(ref) ?? ref;
    return spec.sectionByRef.has(next) ? next : null;
  }
  setState((s) => ({
    files, spec, backlinks: computeBacklinks(spec),
    selectedRef: retainedRef(s.selectedRef),
    editingRef: retainedRef(s.editingRef),
    viewRef: retainedRef(s.viewRef),
    rawChapterKey: s.rawChapterKey && spec.chapterByKey.has(s.rawChapterKey) ? s.rawChapterKey : null,
  }));
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useApp<T>(selector: (state: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export function resetState(overrides: Partial<AppState> = {}): void {
  clearHistory();
  state = { ...initialState, ...overrides };
  for (const listener of listeners) listener();
}
