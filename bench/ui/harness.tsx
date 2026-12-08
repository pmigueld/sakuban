import './dom.ts';
import { installRenderTally, renderTally, resetRenderTally, topRendered } from './countRenders';
import { Profiler, act, type ReactNode } from 'react';
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
import { CompareView } from '../../src/features/compare/CompareView';
import { ColumnsView } from '../../src/features/columns/ColumnsView';
import { DocumentView } from '../../src/features/document/DocumentView';
import type { SpecFileData } from '../../src/core';
import { resetState, setFiles, setState, useApp } from '../../src/store/store';
import { measuredMs } from '../timing.ts';

installRenderTally();

Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;

export { act, fireEvent, screen };

export interface Timing {
  wallMs: number;
  renderMs: number;
  components: number;
  elements: number;
  commits: number;
  names: string;
}

export const lastSamples = new Map<string, Timing>();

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
  return {
    wallMs,
    renderMs,
    components: renderTally.components,
    elements: document.querySelectorAll('*').length,
    commits: renderTally.commits,
    names: count ? topRendered() : '',
  };
}

export function recordSample(name: string, timing: Timing): void {
  lastSamples.set(name, timing);
}

export function sampleSummary(): string {
  return [...lastSamples.entries()]
    .map(([name, timing]) => `${name}: ${format(timing)}`)
    .join('\n');
}

export function sampled(sample: () => Timing): () => any {
  return measuredMs(() => {
    Bun.gc(true);
    return sample().wallMs;
  });
}

export function overrideProperty(target: object, key: string, descriptor: PropertyDescriptor): () => void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  return () => {
    if (original) Object.defineProperty(target, key, original);
    else delete (target as Record<string, unknown>)[key];
  };
}

export function memo<T>(make: () => T): () => T {
  let value: T | undefined;
  let made = false;
  return () => {
    if (!made) {
      value = make();
      made = true;
    }
    return value as T;
  };
}

export function profiled(node: ReactNode) {
  return render(<Profiler id="bench" onRender={collect}>{node}</Profiler>);
}

export function WorkbenchShell() {
  const phase = useApp((s) => s.phase);
  const view = useApp((s) => s.view);
  const layout = useApp((s) => s.layout);
  if (phase !== 'ready') return <p>Opening the workspace…</p>;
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
