import { useSyncExternalStore } from 'react';
import { clearHistory } from './history';
import {
  AgentInfo,
  GitState,
  Run,
  RunEvent,
  RunMode,
  RunScope,
  SpecFileData,
  SpecWorkspace,
  buildWorkspace,
  computeBacklinks,
} from '../core';

export type View = 'document' | 'ledger' | 'compare';
/** How the specification is laid out: one flowing page, or a tree of cards in columns. */
export type Layout = 'page' | 'columns';
export type MarginTab = 'runs' | 'context' | 'history' | 'links';

export interface Notice {
  id: number;
  kind: 'error' | 'info';
  text: string;
}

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
  agents: AgentInfo[];
  /** Whether runs can be started in this workspace, and why not when they cannot. */
  runsAvailable: { available: boolean; reason: string | null };
  /**
   * Whether this server starts agents or only reads runs. A fact from the server, not an interaction
   * phase: controls that change a run are offered only when it is `execute`.
   */
  runMode: RunMode;
  /** Live log lines per run, appended as the server pushes them. */
  liveEvents: Record<string, RunEvent[]>;

  view: View;
  layout: Layout;
  selectedRef: string | null;
  /** Bumped whenever the document should scroll to the selection. */
  scrollNonce: number;
  /** The section at the top of the document view: where the reader is, whatever is selected. */
  viewRef: string | null;
  editingRef: string | null;
  rawChapterKey: string | null;
  contentsOpen: boolean;
  marginOpen: boolean;
  marginTab: MarginTab;
  scope: RunScope;
  contextHighlight: boolean;
  openRunId: string | null;
  compareIds: string[];
  switcherOpen: boolean;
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

/** A side column starts open only where it sits beside the document rather than over it. */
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
  agents: [],
  runsAvailable: { available: false, reason: null },
  // Until the server says otherwise, nothing that changes a run is offered.
  runMode: 'read-only',
  liveEvents: {},

  view: 'document',
  layout: readLayout(),
  selectedRef: null,
  scrollNonce: 0,
  viewRef: null,
  editingRef: null,
  rawChapterKey: null,
  contentsOpen: wideEnough(860) && readFlag('sakuban_contents_open', true),
  marginOpen: wideEnough(1140) && readFlag('sakuban_margin_open', true),
  marginTab: 'runs',
  scope: 'slice',
  contextHighlight: false,
  openRunId: null,
  compareIds: [],
  switcherOpen: false,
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

/** Replaces the chapter list and re-derives everything that depends on it. */
export function setFiles(files: SpecFileData[]): void {
  const spec = buildWorkspace(files);
  setState({ files, spec, backlinks: computeBacklinks(spec) });
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Reads a slice of app state. The selector must return a primitive or a reference already held in
 * state (never a freshly built object), so that unchanged state yields an identical snapshot.
 */
export function useApp<T>(selector: (state: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

/** Test helper: restore the initial state, with no edits to undo. */
export function resetState(overrides: Partial<AppState> = {}): void {
  clearHistory();
  state = { ...initialState, ...overrides };
  for (const listener of listeners) listener();
}
