import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installRenderTally, renderTally, resetRenderTally, topRendered } from './countRenders';
import { Profiler, act, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CompareView } from '../../src/features/compare/CompareView';
import { ColumnsView } from '../../src/features/columns/ColumnsView';
import { DocumentView } from '../../src/features/document/DocumentView';
import { LedgerView } from '../../src/features/ledger/LedgerView';
import type { SpecFileData } from '../../src/core';
import { resetState, setFiles, setState, useApp } from '../../src/store/store';

installRenderTally();

Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;

export { act, fireEvent, screen };

export interface Timing {
  wallMs: number;
  renderMs: number;
  components: number;
  commits: number;
  names: string;
}

const SAMPLE_FILE = join(tmpdir(), 'sakuban-bench-ui.jsonl');

let renderMs = 0;

function collect(_id: string, _phase: string, actualDuration: number): void {
  renderMs += actualDuration;
}

export function measure(run: () => void, options: { count?: boolean } = {}): Timing {
  const count = options.count ?? true;
  renderMs = 0;
  resetRenderTally();
  renderTally.on = count;
  const started = performance.now();
  act(run);
  const wallMs = performance.now() - started;
  renderTally.on = false;
  return { wallMs, renderMs, components: renderTally.components, commits: renderTally.commits, names: count ? topRendered() : '' };
}

export function recordSample(name: string, timing: Timing): void {
  appendFileSync(SAMPLE_FILE, `${JSON.stringify({ name, ...timing })}\n`);
}

export function profiled(node: ReactNode) {
  return render(<Profiler id="bench" onRender={collect}>{node}</Profiler>);
}

export function WorkbenchShell() {
  const phase = useApp((s) => s.phase);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  if (phase !== 'ready') return <p>Opening the workspace…</p>;
  if (view === 'ledger') return <LedgerView readOnly={false} />;
  if (view === 'compare') return <CompareView readOnly={false} />;
  return layout === 'columns' ? <ColumnsView readOnly={false} /> : <DocumentView readOnly={false} />;
}

export function readyStore(files: SpecFileData[], overrides: Record<string, unknown> = {}): void {
  resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false, ...overrides });
  setFiles(files);
}

export function loadingStore(overrides: Record<string, unknown> = {}): void {
  resetState({ phase: 'loading', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false, ...overrides });
}

export function deliverWorkspace(files: SpecFileData[]): void {
  setFiles(files);
  setState({ phase: 'ready' });
}

export function unmountAll(): void {
  cleanup();
  resetRenderTally();
}

export function stallServer(): void {
  const never = () => new Promise<never>(() => {});
  (globalThis as unknown as { fetch: unknown }).fetch = never;
}

export function aimAt(element: Element | null): void {
  document.elementFromPoint = () => element;
}

export function mountPointsTo(ref: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
  if (!element) throw new Error(`no element for ${ref}`);
  return element;
}

export function textArea(label: string): HTMLTextAreaElement {
  const found = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  if (!found) throw new Error(`no textarea labelled ${label}`);
  return found;
}

export function format(timing: Timing): string {
  return `${timing.wallMs.toFixed(2)}ms render ${timing.renderMs.toFixed(2)}ms, ${timing.components} components in ${timing.commits} commits`;
}
