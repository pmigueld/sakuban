import '@testing-library/jest-dom/vitest';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked, unstubAllGlobals } from '../mocks';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { hashText, type Run, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { alignmentTargets } from '../../lib/columns';
import { move, moveInColumn } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';

const realActions = { ...(await import('../../store/actions')) };
vi.mock('../../store/actions', () => ({ ...realActions, dropSection: vi.fn(async () => true) }));

import { dropSection } from '../../store/actions';

const realClient = { ...(await import('../../api/client')) };
vi.mock('../../api/client', () => ({ ...realClient, api: { ...realClient.api, writeFile: vi.fn() } }));

import { api } from '../../api/client';

const COLUMN_HEIGHT = 400;
const COLUMN_WIDTH = 300;
const CANVAS_WIDTH = 600;
const OVERSCAN = 4;

interface SizedViewport {
  innerHeight: number;
  columnHeight: number;
  columnWidth: number;
  canvasWidth: number;
  documentHeight: number;
  cardExtra: number;
  cardHeights: Map<string, number>;
  laidOut: boolean;
}

const SIZED: SizedViewport = {
  innerHeight: 800,
  columnHeight: COLUMN_HEIGHT,
  columnWidth: COLUMN_WIDTH,
  canvasWidth: CANVAS_WIDTH,
  documentHeight: 0,
  cardExtra: 0,
  cardHeights: new Map<string, number>(),
  laidOut: true,
};

function sizeColumn(height: number, width = SIZED.columnWidth): void {
  SIZED.columnHeight = height;
  SIZED.columnWidth = width;
}

function sizeDocument(height: number): void {
  SIZED.documentHeight = height;
}

function sizeCardExtra(extra: number): void {
  SIZED.cardExtra = extra;
}

function sizeCards(heights: Map<string, number>): void {
  SIZED.cardHeights = heights;
}

function sizeLayout(laidOut: boolean): void {
  SIZED.laidOut = laidOut;
}

interface FakeResizeObserverInstance {
  targets: Set<Element>;
  callback: ResizeObserverCallback;
}

const resizeObservers: FakeResizeObserverInstance[] = [];

class FakeResizeObserver {
  targets = new Set<Element>();
  callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeObservers.push(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
    if (target.classList.contains('grow')) {
      setTimeout(() => {
        if (!this.targets.has(target) || !target.isConnected) return;
        deliver([target], [this]);
      }, 25);
    }
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
  }
}

function entriesFor(elements: Element[]): ResizeObserverEntry[] {
  return elements.map((target) => {
    const element = target as HTMLElement;
    const height = element.offsetHeight;
    const width = element.clientWidth || SIZED.columnWidth;
    return {
      target,
      borderBoxSize: [{ blockSize: height, inlineSize: width }],
      contentRect: { width, height },
    } as unknown as ResizeObserverEntry;
  });
}

function deliver(elements: Element[], receivers: FakeResizeObserverInstance[]): void {
  if (elements.length === 0) return;
  const entries = entriesFor(elements);
  for (const observer of receivers) observer.callback(entries, observer as unknown as ResizeObserver);
}

function resizeRows(column: HTMLElement): void {
  for (const observer of [...resizeObservers]) {
    const rows = [...observer.targets].filter((target) => target.classList.contains('grow') && column.contains(target));
    deliver(rows, [observer]);
  }
}

function startRowReports(column: HTMLElement): () => void {
  let frame = 0;
  let running = true;
  const report = () => {
    if (!running) return;
    resizeRows(column);
    frame = requestAnimationFrame(report);
  };
  frame = requestAnimationFrame(report);
  return () => {
    running = false;
    cancelAnimationFrame(frame);
  };
}

function fireResize(target: Element): void {
  for (const observer of [...resizeObservers]) {
    if (!observer.targets.has(target)) continue;
    const width = target instanceof HTMLElement ? target.clientWidth : 0;
    const height = target instanceof HTMLElement ? target.clientHeight : 0;
    const entry = { target, contentRect: { width, height } } as unknown as ResizeObserverEntry;
    observer.callback([entry], observer as unknown as ResizeObserver);
  }
}

function maxScrollTop(element: Element): number {
  if (!element.classList.contains('gcol')) return Number.POSITIVE_INFINITY;
  const list = element.querySelector<HTMLElement>('.gwin');
  const total = list ? parseFloat(list.style.height) || 0 : 0;
  return Math.max(0, total - SIZED.columnHeight);
}

const scrollTops = new WeakMap<Element, number>();
const scrollLefts = new WeakMap<Element, number>();
const saved: Array<{ target: object; key: string; descriptor?: PropertyDescriptor }> = [];

function resetSaved(): void {
  saved.length = 0;
}

function override(target: object, key: string, descriptor: PropertyDescriptor): void {
  saved.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) });
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
}

function cardHeight(ref: string | undefined): number {
  if (!ref) return 60;
  const fixed = SIZED.cardHeights.get(ref);
  if (fixed !== undefined) return fixed;
  let sum = 0;
  for (const letter of ref) sum += letter.charCodeAt(0);
  return 80 + (sum % 3) * 20 + SIZED.cardExtra;
}

function contentHeight(element: Element | null): number {
  if (!element || !SIZED.laidOut) return 0;
  if (element.classList.contains('ggroup-label')) return 20;
  if (element.classList.contains('gpreamble')) return 60;
  if (element.classList.contains('gslot')) return 44;
  if (element.classList.contains('gadd-first')) return 22;
  if (element.classList.contains('gcard')) return cardHeight((element as HTMLElement).dataset.ref);
  return 0;
}

function rowPad(row: HTMLElement): number {
  return parseFloat(row.style.paddingTop) || 0;
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function installViewport(options: { innerHeight?: number } = {}): void {
  resetSaved();
  resizeObservers.length = 0;
  SIZED.innerHeight = options.innerHeight ?? 800;
  SIZED.columnHeight = COLUMN_HEIGHT;
  SIZED.columnWidth = COLUMN_WIDTH;
  SIZED.canvasWidth = CANVAS_WIDTH;
  SIZED.documentHeight = 0;
  SIZED.cardExtra = 0;
  SIZED.cardHeights = new Map<string, number>();
  SIZED.laidOut = true;
  override(window, 'innerHeight', { value: SIZED.innerHeight, writable: true });
  override(window, 'requestAnimationFrame', {
    value: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16) as unknown as number,
  });
  override(window, 'cancelAnimationFrame', { value: (id: number) => clearTimeout(id) });
  override(globalThis, 'ResizeObserver', { value: FakeResizeObserver as unknown as typeof ResizeObserver });
  override(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      if (this.classList.contains('gcol')) return SIZED.columnHeight;
      if (this.classList.contains('grow')) return SIZED.laidOut ? rowPad(this) + contentHeight(this.firstElementChild) : 0;
      return contentHeight(this);
    },
  });
  override(HTMLElement.prototype, 'clientHeight', {
    get(this: Element) {
      if (this === document.documentElement) return SIZED.documentHeight;
      return this.classList.contains('gcol') ? SIZED.columnHeight : 0;
    },
  });
  override(HTMLElement.prototype, 'clientWidth', {
    get(this: Element) {
      if (this.classList.contains('gcanvas')) return SIZED.canvasWidth;
      return this.classList.contains('gcol') ? SIZED.columnWidth : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetWidth', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? SIZED.columnWidth : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetLeft', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? Number(this.dataset.depth ?? 0) * SIZED.columnWidth : 0;
    },
  });
  override(Element.prototype, 'scrollTop', {
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrollTops.set(this, Math.max(0, Math.min(value, maxScrollTop(this))));
    },
  });
  override(Element.prototype, 'scrollHeight', {
    get(this: Element) {
      const list = this.querySelector<HTMLElement>('.gwin');
      return this.classList.contains('gcol') && list ? parseFloat(list.style.height) || 0 : 0;
    },
  });
  override(Element.prototype, 'scrollLeft', {
    get(this: Element) {
      return scrollLefts.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrollLefts.set(this, Math.max(0, value));
    },
  });
  override(Element.prototype, 'scrollTo', {
    value(this: Element, options: ScrollToOptions) {
      if (options && typeof options === 'object') {
        if (typeof options.top === 'number') this.scrollTop = options.top;
        if (typeof options.left === 'number') this.scrollLeft = options.left;
      }
      this.dispatchEvent(new Event('scroll'));
    },
  });
  override(Element.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      if (this.classList.contains('gcol')) {
        return rectOf(Number((this as HTMLElement).dataset.depth ?? 0) * SIZED.columnWidth, 0, SIZED.columnWidth, SIZED.columnHeight);
      }
      if (this.classList.contains('gcanvas')) return rectOf(0, 0, SIZED.canvasWidth, SIZED.columnHeight);
      const row = this.closest?.('.grow');
      if (row instanceof HTMLElement) {
        const col = row.closest('.gcol');
        const top = parseFloat(row.style.top) || 0;
        return rectOf(0, top + rowPad(row) - (col?.scrollTop ?? 0), SIZED.columnWidth, contentHeight(this));
      }
      const col = this.closest?.('.gcol');
      if (col) return rectOf(0, -col.scrollTop, SIZED.columnWidth, contentHeight(this));
      return rectOf(0, 0, 0, 0);
    },
  });
}

function restoreViewport(): void {
  for (const item of saved.reverse()) {
    if (item.descriptor) Object.defineProperty(item.target, item.key, item.descriptor);
    else delete (item.target as Record<string, unknown>)[item.key];
  }
  saved.length = 0;
}

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

function longSpec(count: number): SpecFileData[] {
  const parts = ['# One'];
  for (let index = 0; index < count; index++) parts.push('', `## S${index}`, '', `Body of S${index}.`);
  return [file('01-one.md', parts.join('\n'))];
}

function runOn(sectionRef: string): Run {
  return {
    id: `run-${sectionRef}`,
    sectionRef,
    sectionTitle: 'S',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'agent',
    agentLabel: 'Agent',
    agentVersion: null,
    model: 'model',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'revision',
    contextChars: 10,
    contextTokensEstimate: 3,
    contextParts: [],
    status: 'succeeded',
    endReason: null,
    createdAt: '2026-11-01T09:00:00.000Z',
    startedAt: '2026-11-01T09:00:05.000Z',
    finishedAt: '2026-11-01T09:01:00.000Z',
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      costUsd: 0.25,
      turns: 3,
      byModel: {},
      complete: true,
      costIsEstimate: false,
    },
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
  };
}

function columnsOf(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.gcol')];
}

function columnAt(container: HTMLElement, depth: number): HTMLElement {
  const column = container.querySelector<HTMLElement>(`.gcol[data-depth="${depth}"]`);
  if (!column) throw new Error(`no column at depth ${depth}`);
  return column;
}

async function untilColumns(container: HTMLElement, what: string, ready: () => boolean, deadlineMs = 20_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    if (ready()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function expectWindowed(container: HTMLElement, depth = 1): Promise<HTMLElement> {
  await untilColumns(container, `a windowed column at depth ${depth}`, () => {
    const column = container.querySelector<HTMLElement>(`.gcol[data-depth="${depth}"]`);
    return column !== null && column.classList.contains('is-windowed') && column.querySelector('.gwin') !== null;
  });
  const column = columnAt(container, depth);
  expect(column.classList.contains('is-windowed')).toBe(true);
  expect(column.querySelector('.gwin')).not.toBeNull();
  return column;
}

function rowOf(container: HTMLElement, ref: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-ref="${ref}"]`)?.closest<HTMLElement>('.grow') ?? null;
}

function rowTop(row: HTMLElement): number {
  return parseFloat(row.style.top) || 0;
}

function spanOf(container: HTMLElement, ref: string): { top: number; bottom: number } | null {
  const card = container.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
  const row = card?.closest<HTMLElement>('.grow');
  if (!card || !row) return null;
  const top = rowTop(row) + rowPad(row);
  return { top, bottom: top + card.offsetHeight };
}

function expectedScroll(spans: Array<{ top: number; bottom: number }>): number {
  const top = Math.min(...spans.map((span) => span.top));
  const bottom = Math.max(...spans.map((span) => span.bottom));
  const fits = bottom - top <= COLUMN_HEIGHT - 24;
  return Math.max(0, fits ? (top + bottom) / 2 - COLUMN_HEIGHT / 2 : top - 12);
}

function columnState(container: HTMLElement): string {
  return columnsOf(container)
    .map((column) => {
      const rows = [...column.querySelectorAll<HTMLElement>('.grow')]
        .map((row) => `${row.dataset.rowKey}:${row.style.top}:${row.offsetHeight}`)
        .join(',');
      return `${column.dataset.align}:${column.scrollTop}:${column.querySelector<HTMLElement>('.gwin')?.style.height ?? ''}:${rows}`;
    })
    .join('|');
}

async function settleUntilIdle(container: HTMLElement, measure: boolean, deadlineMs = 20_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let previous = '';
  for (;;) {
    await act(async () => {
      for (const column of columnsOf(container)) {
        fireEvent.scroll(column);
        if (measure) resizeRows(column);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const columns = columnsOf(container);
    const idle = columns.length > 0 && columns.every((column) => column.dataset.align === 'idle');
    const now = columnState(container);
    if (idle && now === previous) return;
    if (Date.now() > deadline) throw new Error('timed out waiting for the alignment to come to rest');
    previous = now;
  }
}

const settle = (container: HTMLElement): Promise<void> => settleUntilIdle(container, false);
const settleMeasured = (container: HTMLElement): Promise<void> => settleUntilIdle(container, true);

function setScroll(column: HTMLElement, top: number): void {
  act(() => {
    column.scrollTop = top;
    fireEvent.scroll(column);
  });
}

function expectRowSpacing(column: HTMLElement, card: number): void {
  const rows = [...column.querySelectorAll<HTMLElement>('.grow')];
  expect(rows.length).toBeGreaterThan(2);
  expect((rows[0].firstElementChild as HTMLElement | null)?.offsetHeight).toBe(card);
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    const next = rows[index];
    expect(rowTop(next)).toBeGreaterThanOrEqual(rowTop(previous) + previous.offsetHeight - 0.5);
    expect(rowTop(next)).toBeCloseTo(rowTop(previous) + previous.offsetHeight, 0);
  }
}

async function pause(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  mocked(api.writeFile).mockReset();
  mocked(dropSection).mockClear();
  mocked(api.writeFile).mockImplementation(async (body) => ({
    file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
  }));
  Element.prototype.setPointerCapture = () => {};
});

afterEach(() => {
  getState().editSession?.actor.send({ type: 'CLOSE' });
  cleanup();
  restoreViewport();
  unstubAllGlobals();
});

describe('a sized column draws only the rows near its viewport', () => {
  it('windows every column once the viewport has a size, and keeps the unmeasured tree otherwise', async () => {
    setFiles(longSpec(60));
    const unmeasured = render(<ColumnsView readOnly={false} />);
    expect(unmeasured.container.querySelector('.is-windowed')).toBeNull();
    expect(unmeasured.container.querySelector('.gwin')).toBeNull();
    expect(unmeasured.container.querySelectorAll('.gcard[data-ref]')).toHaveLength(61);
    unmeasured.unmount();

    installViewport();
    const windowed = render(<ColumnsView readOnly={false} />);
    await expectWindowed(windowed.container);
    for (const column of columnsOf(windowed.container)) expect(column.classList.contains('is-windowed')).toBe(true);
    expect(columnAt(windowed.container, 1).querySelectorAll('.gcard[data-ref]').length).toBeLessThan(30);
    expect(windowed.container.querySelector('[data-ref="01-one#s59"]')).toBeNull();
  });

  it('keeps the mounted rows covering the viewport plus overscan at any scroll position', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const gwin = column.querySelector<HTMLElement>('.gwin');
    if (!gwin) throw new Error('no windowed list');
    const total = parseFloat(gwin.style.height);
    expect(total).toBeGreaterThan(COLUMN_HEIGHT * 8);

    for (const top of [0, 500, 1200, 2400, total - COLUMN_HEIGHT]) {
      setScroll(column, top);
      const rows = [...column.querySelectorAll<HTMLElement>('.grow')];
      const mounted = rows.map((row) => ({ index: Number(row.dataset.index), top: rowTop(row), height: row.offsetHeight }));
      for (let index = 1; index < mounted.length; index++) expect(mounted[index].index).toBe(mounted[index - 1].index + 1);
      expect(mounted.length).toBeLessThan(30);
      expect(mounted.length).toBeGreaterThan(1);
      const start = Math.max(column.scrollTop, mounted[0].top);
      const end = Math.min(column.scrollTop + COLUMN_HEIGHT, total - Math.round(window.innerHeight * 0.46));
      const coveredAtStart = mounted.some((row) => row.top <= start && row.top + row.height > start);
      const coveredAtEnd = mounted.some((row) => row.top < end && row.top + row.height >= end);
      expect(coveredAtStart).toBe(true);
      expect(coveredAtEnd).toBe(true);
      if (top === 1200 || top === 2400) {
        expect(mounted[0].top + mounted[0].height).toBeLessThanOrEqual(column.scrollTop);
        expect(mounted[mounted.length - 1].top).toBeGreaterThanOrEqual(column.scrollTop + COLUMN_HEIGHT);
        expect(mounted.length).toBeGreaterThan(COLUMN_HEIGHT / 80);
        expect(mounted.length).toBeLessThanOrEqual(Math.ceil(COLUMN_HEIGHT / 80) + 2 * OVERSCAN + 4);
      }
    }
    await settle(view.container);
  });
});

describe('rows that must never unmount while out of view', () => {
  it('keeps the selected card mounted when the column scrolls away from it', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ selectedRef: '01-one#s40' });
    const view = render(<ColumnsView readOnly={false} />);
    await settle(view.container);
    const column = await expectWindowed(view.container);
    setScroll(column, 0);
    const row = rowOf(view.container, '01-one#s40');
    expect(row).not.toBeNull();
    expect(rowTop(row as HTMLElement)).toBeGreaterThan(COLUMN_HEIGHT);
    expect(column.querySelector('[data-ref="01-one#s40"]')).toHaveAttribute('data-light', 'selected');
  });

  it('keeps the card being edited, with its editor, mounted when the column scrolls away', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const title = column.querySelector<HTMLElement>('[data-ref="01-one#s0"] .gcard-title');
    if (!title) throw new Error('no title');
    act(() => {
      fireEvent.doubleClick(title);
    });
    expect(getState().editingRef).toBe('01-one#s0');
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    setScroll(column, 3000);
    const card = column.querySelector<HTMLElement>('[data-ref="01-one#s0"]');
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute('data-editing', 'true');
    expect(within(card as HTMLElement).getByLabelText('Title')).toBeInTheDocument();
  });

  it('keeps the dragged card mounted when the column scrolls away from it', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const head = column.querySelector<HTMLElement>('[data-ref="01-one#s0"] .gcard-head');
    if (!head) throw new Error('no head');
    act(() => {
      fireEvent.pointerDown(head, { clientX: 450, clientY: 100, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 450, clientY: 140, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    });
    expect(document.documentElement.getAttribute('data-gesture')).toBe('dragging');
    setScroll(column, 3000);
    expect(column.querySelector('[data-ref="01-one#s0"]')).toHaveAttribute('data-dragging', 'true');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
  });

  it('keeps the row holding the focused element mounted, and lets it go once focus leaves', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ runs: [runOn('01-one#s2')] });
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    setScroll(column, 500);
    const runs = column.querySelector<HTMLElement>('[data-ref="01-one#s2"] .gcard-runs');
    if (!runs) throw new Error('no run button');
    act(() => {
      runs.focus();
    });
    expect(document.activeElement).toBe(runs);
    setScroll(column, 3000);
    expect(column.querySelector('[data-ref="01-one#s2"]')).not.toBeNull();
    act(() => {
      runs.blur();
    });
    setScroll(column, 3000);
    expect(column.querySelector('[data-ref="01-one#s2"]')).toBeNull();
  });
});

describe('alignment with unmounted cards', () => {
  const ALIGNED = [
    file(
      '01-one.md',
      ['# One', '', '## Alpha', '', ...Array.from({ length: 12 }, (_, index) => [`### A${index}`, '', `Alpha body ${index}.`, '']).flat(), '## Beta', '', 'Beta body.'].join('\n')
    ),
  ];

  it('puts the selected card and its related cards where the old column would have put them, for every selection', async () => {
    installViewport();
    setFiles(ALIGNED);
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container);
    const refs = getState().spec.sections.map((section) => section.ref);
    expect(refs.length).toBe(15);

    for (const selectedRef of refs) {
      act(() => setState({ selectedRef }));
      await settle(view.container);
      const targets = alignmentTargets(getState().spec, selectedRef);
      const selected = getState().spec.sectionByRef.get(selectedRef);
      if (!selected) throw new Error(`no section ${selectedRef}`);

      for (const column of columnsOf(view.container)) {
        const depth = Number(column.dataset.depth);
        const columnTargets = targets.get(depth);
        if (!columnTargets) continue;
        const spans = columnTargets.map((ref) => spanOf(view.container, ref));
        expect(spans[0]).not.toBeNull();
        const everyRef = spans.every((span): span is { top: number; bottom: number } => span !== null);
        const expected = everyRef ? expectedScroll(spans as Array<{ top: number; bottom: number }>) : spans[0]!.top - 12;
        expect(Math.abs(column.scrollTop - expected)).toBeLessThanOrEqual(1);
        if (!everyRef) {
          const first = spans[0] as { top: number; bottom: number };
          expect(first.top).toBeGreaterThanOrEqual(column.scrollTop);
          expect(first.top).toBeLessThanOrEqual(column.scrollTop + COLUMN_HEIGHT);
        }
      }

      const selectedColumn = columnAt(view.container, selected.depth);
      const canvas = view.container.querySelector<HTMLElement>('.gcanvas');
      expect(canvas?.scrollLeft).toBe(Math.max(0, selectedColumn.offsetLeft - (CANVAS_WIDTH - COLUMN_WIDTH) / 2));
    }
  });

  it('centres a related set of cards that fits the column', async () => {
    installViewport();
    setFiles(ALIGNED);
    setState({ selectedRef: '01-one#a3' });
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container);
    await settle(view.container);
    const column = columnAt(view.container, 1);
    const span = spanOf(view.container, '01-one#alpha');
    expect(span).not.toBeNull();
    const expected = expectedScroll([span as { top: number; bottom: number }]);
    expect(Math.abs(column.scrollTop - expected)).toBeLessThanOrEqual(1);
    expect(column.scrollTop).toBeGreaterThan(0);
  });
});

describe('the other ways into a card keep working in a windowed column', () => {
  it('aims at a card that scrolls into view under the pointer during a drag', async () => {
    installViewport();
    setFiles(longSpec(60));
    document.elementFromPoint = () => document.querySelector('[data-ref="01-one#s59"] .gcard-head');
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const head = column.querySelector<HTMLElement>('[data-ref="01-one#s0"] .gcard-head');
    if (!head) throw new Error('no head');
    act(() => {
      fireEvent.pointerDown(head, { clientX: 450, clientY: 100, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 450, clientY: 140, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    });
    expect(view.container.querySelector('[data-drop]')).toBeNull();
    setScroll(column, 3200);
    expect(column.querySelector('[data-ref="01-one#s59"]')).not.toBeNull();
    act(() => {
      fireEvent.pointerMove(window, { clientX: 450, clientY: 200, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    });
    expect(column.querySelector('[data-ref="01-one#s59"]')).toHaveAttribute('data-drop', 'child');
    expect(column.querySelector('[data-ref="01-one#s0"]')).toHaveAttribute('data-dragging', 'true');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
  });

  it('scrolls to the child slot in a column with no targets and adds the subsection there', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ selectedRef: '01-one#s0' });
    const view = render(<ColumnsView readOnly={false} />);
    await settle(view.container);
    const column = await expectWindowed(view.container, 2);
    const slot = column.querySelector<HTMLElement>('.gslot');
    expect(slot).not.toBeNull();
    const row = slot?.closest<HTMLElement>('.grow');
    if (!row) throw new Error('no slot row');
    expect(rowTop(row)).toBeGreaterThanOrEqual(column.scrollTop);
    expect(rowTop(row) + row.offsetHeight).toBeLessThanOrEqual(column.scrollTop + COLUMN_HEIGHT + 1);
    act(() => {
      fireEvent.click(slot as HTMLElement);
    });
    await waitFor(() => expect(getState().spec.sectionByRef.get('01-one#s0')?.childIds).toHaveLength(1));
  });

  it('drops a card onto a card in another column, with the ghost naming the place', async () => {
    installViewport();
    setFiles(longSpec(60));
    document.elementFromPoint = () => document.querySelector('[data-ref="01-one#one"] .gcard-head');
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const head = column.querySelector<HTMLElement>('[data-ref="01-one#s0"] .gcard-head');
    if (!head) throw new Error('no head');
    act(() => {
      fireEvent.pointerDown(head, { clientX: 450, clientY: 100, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 150, clientY: 150, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    });
    expect(view.container.querySelector('[data-ref="01-one#one"]')).toHaveAttribute('data-drop');
    expect(view.container.querySelector('.gdrag-where')?.textContent).toContain('One');
    act(() => {
      fireEvent.pointerUp(window, { clientX: 150, clientY: 150, buttons: 0, pointerId: 1, pointerType: 'mouse' });
    });
    expect(dropSection).toHaveBeenCalledTimes(1);
    expect(mocked(dropSection).mock.calls[0].slice(0, 2)).toEqual(['01-one#s0', '01-one#one']);
  });

  it('moves the selection with the keyboard and keeps the new card in view', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ selectedRef: '01-one#s0' });
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container);
    await settle(view.container);
    act(() => moveInColumn('down'));
    await settle(view.container);
    expect(getState().selectedRef).toBe('01-one#s1');
    const column = columnAt(view.container, 1);
    const card = view.container.querySelector<HTMLElement>('[data-ref="01-one#s1"]');
    expect(card).toHaveAttribute('data-light', 'selected');
    const row = card?.closest<HTMLElement>('.grow');
    if (!row) throw new Error('no selected row');
    expect(rowTop(row) + rowPad(row)).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(rowTop(row) + row.offsetHeight).toBeLessThanOrEqual(column.scrollTop + COLUMN_HEIGHT + 1);
    act(() => move('parent'));
    await settle(view.container);
    expect(getState().selectedRef).toBe('01-one#one');
    expect(view.container.querySelector('[data-ref="01-one#one"]')).toHaveAttribute('data-light', 'selected');
  });

  it('follows the compiled context for its lights when highlighting is on', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ selectedRef: '01-one#s2', contextHighlight: true });
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container);
    await settle(view.container);
    expect(view.container.querySelector('[data-ref="01-one#s2"]')).toHaveAttribute('data-light', 'selected');
    expect(view.container.querySelector('[data-ref="01-one#one"]')).toHaveAttribute('data-light', 'within');
  });

  it('opens the chapter raw text from its opening card', async () => {
    installViewport();
    setFiles([file('01-one.md', ['Opening words.', '', '# One', '', '## Alpha', '', 'A body.'].join('\n'))]);
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container, 0);
    const preamble = view.container.querySelector<HTMLElement>('.gpreamble');
    expect(preamble).not.toBeNull();
    act(() => {
      fireEvent.doubleClick(preamble as HTMLElement);
    });
    expect(getState()).toMatchObject({ layout: 'page', rawChapterKey: '01-one', editSession: { what: 'chapter' } });
  });

  it('keeps the lights and the trail, and drops the editing controls when reading', async () => {
    installViewport();
    setFiles([file('01-one.md', ['# One', '', '## Alpha', '', 'A body.', '', '## Beta', '', 'B body.'].join('\n'))]);
    setState({ selectedRef: '01-one#alpha' });
    const view = render(<ColumnsView readOnly={false} />);
    await expectWindowed(view.container);
    await settle(view.container);
    expect(view.container.querySelector('[data-ref="01-one#alpha"]')).toHaveAttribute('data-light', 'selected');
    expect(view.container.querySelector('[data-ref="01-one#beta"]')).toHaveAttribute('data-light', 'near');
    const trail = view.getByRole('navigation', { name: 'Path to the selected section' });
    expect(within(trail).getAllByRole('button').map((item) => item.textContent)).toEqual(['One', 'Alpha']);
    view.unmount();

    const reading = render(<ColumnsView readOnly />);
    await expectWindowed(reading.container);
    await settle(reading.container);
    expect(reading.container.querySelector('.gcard-grip')).toBeNull();
    expect(reading.container.querySelector('.gslot')).toBeNull();
    expect(reading.container.querySelector('.gadd-first')).toBeNull();
  });
});

describe('the card itself is the same in both column modes', () => {
  it('keeps the selected card’s markup byte for byte', async () => {
    setFiles([file('01-one.md', ['# One', '', '## Alpha', '', 'A body.', '', '## Beta', '', 'B body.'].join('\n'))]);
    setState({ selectedRef: '01-one#alpha' });
    const normalized = (html: string | undefined) => html?.replace(/ui-sdk-[A-Za-z0-9_-]+/g, 'ui-sdk-generated');
    const full = render(<ColumnsView readOnly={false} />);
    const before = normalized(full.container.querySelector<HTMLElement>('[data-ref="01-one#alpha"]')?.outerHTML);
    full.unmount();
    installViewport();
    const windowed = render(<ColumnsView readOnly={false} />);
    await expectWindowed(windowed.container);
    const after = normalized(windowed.container.querySelector<HTMLElement>('[data-ref="01-one#alpha"]')?.outerHTML);
    expect(after).toBe(before);
    expect(after).not.toBeUndefined();
  });
});

describe('a settle that cannot move the column, or that the reader interrupts', () => {
  const TALL = { innerHeight: 3000, column: 2920 };
  const PAIRED = [
    file(
      '01-one.md',
      [
        '# One',
        ...Array.from({ length: 60 }, (_, index) => [`## P${index}`, '', `Parent ${index}.`, '', `### C${index}`, '', `Child ${index}.`]).flat(),
      ].join('\n')
    ),
  ];

  async function mountTall(): Promise<{ container: HTMLElement; column: HTMLElement }> {
    installViewport({ innerHeight: TALL.innerHeight });
    sizeColumn(TALL.column);
    setFiles(PAIRED);
    const view = render(<ColumnsView readOnly={false} />);
    return { container: view.container, column: await expectWindowed(view.container, 2) };
  }

  it('stops at its live end in fewer passes than the limit, even when the last row measures exactly its estimate', async () => {
    installViewport({ innerHeight: TALL.innerHeight });
    sizeColumn(TALL.column);
    sizeCards(new Map([['01-one#c59', 51]]));
    setFiles(PAIRED);
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container, 2);
    const writes: number[] = [];
    const apply = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void;
    column.scrollTo = ((options?: ScrollToOptions) => {
      if (options && typeof options === 'object' && typeof options.top === 'number' && options.behavior !== undefined) writes.push(options.top);
      apply.call(column, options as ScrollToOptions);
    }) as typeof column.scrollTo;

    act(() => setState({ selectedRef: '01-one#p59' }));
    await settleMeasured(view.container);
    const target = view.container.querySelector<HTMLElement>('[data-ref="01-one#c59"]');
    expect(target).not.toBeNull();
    const row = target?.closest<HTMLElement>('.grow');
    if (!row || !target) throw new Error('no target row');
    const top = rowTop(row) + rowPad(row);
    expect(top).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(top + target.offsetHeight).toBeLessThanOrEqual(column.scrollTop + column.clientHeight + 1);
    expect(writes.length).toBeLessThan(8);

    const settledWrites = writes.length;
    const settledTop = column.scrollTop;
    await pause(250);
    expect(writes.length).toBe(settledWrites);
    expect(column.scrollTop).toBe(settledTop);
    expect(view.container.querySelector('[data-ref="01-one#p59"]')).toHaveAttribute('data-light', 'selected');
  });

  it('settles a lone slot in one pass, not at the pass limit, though its height is its estimate', async () => {
    installViewport();
    setFiles([file('01-one.md', ['# One', '', '## A', '', 'Text A.', '', '## B', '', 'Text B.'].join('\n'))]);
    const view = render(<ColumnsView readOnly={false} />);
    act(() => setState({ selectedRef: '01-one#a' }));
    await pause(200);
    const column = await expectWindowed(view.container, 2);
    expect(column.querySelector('.gslot')).not.toBeNull();

    const writes: Array<{ top: number; behavior: ScrollBehavior }> = [];
    const apply = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void;
    column.scrollTo = ((options?: ScrollToOptions) => {
      if (options && typeof options === 'object' && typeof options.top === 'number' && options.behavior !== undefined) writes.push({ top: options.top, behavior: options.behavior });
      apply.call(column, options as ScrollToOptions);
    }) as typeof column.scrollTo;

    act(() => setState({ selectedRef: '01-one#b' }));
    await pause(200);
    const slot = column.querySelector<HTMLElement>('.gslot');
    expect(slot).not.toBeNull();
    const row = slot?.closest<HTMLElement>('.grow');
    if (!row || !slot) throw new Error('no slot row');
    const top = rowTop(row) + rowPad(row);
    expect(top).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(top + slot.offsetHeight).toBeLessThanOrEqual(column.scrollTop + column.clientHeight + 1);
    expect(Math.abs(column.scrollTop - (rowTop(row) + row.offsetHeight / 2 - column.clientHeight / 2))).toBeLessThanOrEqual(1);
    expect(writes).toHaveLength(1);
    expect(writes[0].behavior).toBe('smooth');
  });

  it('does not settle a slot whose row has no layout yet', async () => {
    installViewport();
    sizeLayout(false);
    setFiles([file('01-one.md', ['# One', '', '## A', '', 'Text A.', '', '## B', '', 'Text B.'].join('\n'))]);
    const view = render(<ColumnsView readOnly={false} />);
    act(() => setState({ selectedRef: '01-one#a' }));
    await pause(60);
    const column = await expectWindowed(view.container, 2);
    act(() => setState({ selectedRef: '01-one#b' }));
    await pause(70);
    sizeLayout(true);
    await settleMeasured(view.container);

    const slot = column.querySelector<HTMLElement>('.gslot');
    expect(slot).not.toBeNull();
    const row = slot?.closest<HTMLElement>('.grow');
    if (!row || !slot) throw new Error('no slot row');
    const centre = rowTop(row) + row.offsetHeight / 2 - column.clientHeight / 2;
    expect(Math.abs(column.scrollTop - centre)).toBeLessThanOrEqual(1);
  });

  it('keeps correcting the tall column when its rows had no layout at the selection', async () => {
    installViewport({ innerHeight: TALL.innerHeight });
    sizeColumn(TALL.column);
    sizeLayout(false);
    setFiles(PAIRED);
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container, 2);
    await pause(60);
    act(() => setState({ selectedRef: '01-one#p59' }));
    await pause(40);
    sizeLayout(true);
    await settleMeasured(view.container);

    const target = view.container.querySelector<HTMLElement>('[data-ref="01-one#c59"]');
    expect(target).not.toBeNull();
    const row = target?.closest<HTMLElement>('.grow');
    if (!row || !target) throw new Error('no target row');
    const top = rowTop(row) + rowPad(row);
    expect(top).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(top + target.offsetHeight).toBeLessThanOrEqual(column.scrollTop + column.clientHeight + 1);
  });

  it('does not accept the end while the virtualizer has outgrown the committed scroll height', async () => {
    installViewport({ innerHeight: 1000 });
    sizeColumn(1400);
    const heights = new Map<string, number>();
    for (let index = 0; index <= 54; index++) heights.set(`01-one#c${index}`, 51);
    for (let index = 55; index <= 59; index++) heights.set(`01-one#c${index}`, 300);
    sizeCards(heights);
    setFiles(PAIRED);
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container, 2);
    const stopReports = startRowReports(column);
    try {
      act(() => setState({ selectedRef: '01-one#p59' }));
      await pause(120);
    } finally {
      stopReports();
    }
    await settleMeasured(view.container);

    const target = view.container.querySelector<HTMLElement>('[data-ref="01-one#c59"]');
    expect(target).not.toBeNull();
    const row = target?.closest<HTMLElement>('.grow');
    if (!row || !target) throw new Error('no target row');
    const top = rowTop(row) + rowPad(row);
    expect(top).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(top + target.offsetHeight).toBeLessThanOrEqual(column.scrollTop + column.clientHeight + 1);
  });

  it('keeps correcting while the first position is clamped, until the target has mounted and grown the column', async () => {
    installViewport({ innerHeight: 1000 });
    sizeColumn(1400);
    sizeCards(new Map(Array.from({ length: 14 }, (_, index) => [`01-one#c${46 + index}`, 300])));
    setFiles(PAIRED);
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container, 2);
    act(() => setState({ selectedRef: '01-one#p59' }));
    await pause(60);
    const first = column.scrollTop;
    expect(first).toBeGreaterThan(0);
    await settleMeasured(view.container);

    const target = view.container.querySelector<HTMLElement>('[data-ref="01-one#c59"]');
    expect(target).not.toBeNull();
    const row = target?.closest<HTMLElement>('.grow');
    if (!row || !target) throw new Error('no target row');
    const top = rowTop(row) + rowPad(row);
    expect(top).toBeGreaterThanOrEqual(column.scrollTop - 1);
    expect(top + target.offsetHeight).toBeLessThanOrEqual(column.scrollTop + 1400 + 1);
  });

  const INTERRUPTS: Array<[string, (column: HTMLElement) => void]> = [
    ['the wheel', (column) => fireEvent.wheel(column)],
    ['a press', (column) => fireEvent.pointerDown(column, { clientX: 450, clientY: 100, button: 0, buttons: 1, pointerId: 2, pointerType: 'mouse' })],
    ['a touch', (column) => fireEvent.touchStart(column)],
    ['a scroll key', () => fireEvent.keyDown(window, { key: 'PageDown' })],
  ];

  for (const [name, interrupt] of INTERRUPTS) {
    it(`lets go as soon as the reader uses ${name} while it is settling`, async () => {
      const { column } = await mountTall();
      let machineWrites = 0;
      const apply = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void;
      column.scrollTo = ((options?: ScrollToOptions) => {
        if (options && typeof options === 'object' && options.behavior !== undefined) machineWrites += 1;
        apply.call(column, options as ScrollToOptions);
      }) as typeof column.scrollTo;
      act(() => setState({ selectedRef: '01-one#p59' }));
      const before = machineWrites;
      act(() => {
        column.scrollTop = 900;
      });
      act(() => interrupt(column));
      await pause(200);
      expect(machineWrites).toBe(before);
    });
  }

  const PROTECTED: Array<[string, (column: HTMLElement, container: HTMLElement) => void]> = [
    [
      'a key typed in an input',
      (column) => {
        const input = document.createElement('input');
        column.append(input);
        fireEvent.keyDown(input, { key: 'ArrowDown' });
      },
    ],
    [
      'a key typed in a select',
      (column) => {
        const select = document.createElement('select');
        column.append(select);
        fireEvent.keyDown(select, { key: 'ArrowDown' });
      },
    ],
    [
      'a key typed in an editable box',
      (column) => {
        const box = document.createElement('div');
        box.setAttribute('contenteditable', 'true');
        column.append(box);
        fireEvent.keyDown(box, { key: 'ArrowDown' });
      },
    ],
    [
      'a key in a menu',
      (column) => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        const item = document.createElement('button');
        item.type = 'button';
        menu.append(item);
        column.append(menu);
        fireEvent.keyDown(item, { key: 'ArrowDown' });
      },
    ],
    ['a key with a modifier', () => fireEvent.keyDown(window, { key: 'ArrowDown', ctrlKey: true })],
    [
      'a key another handler already took',
      () => {
        const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        event.preventDefault();
        window.dispatchEvent(event);
      },
    ],
  ];

  it('keeps settling when the reader presses a key typed in the card editor', async () => {
    const { container, column } = await mountTall();
    const title = columnAt(container, 1).querySelector<HTMLElement>('[data-ref="01-one#p1"] .gcard-title');
    if (!title) throw new Error('no title to edit');
    act(() => {
      fireEvent.doubleClick(title);
    });
    expect(getState().editSession).not.toBeNull();
    let machineWrites = 0;
    const apply = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void;
    column.scrollTo = ((options?: ScrollToOptions) => {
      if (options && typeof options === 'object' && options.behavior !== undefined) machineWrites += 1;
      apply.call(column, options as ScrollToOptions);
    }) as typeof column.scrollTo;
    act(() => setState({ selectedRef: '01-one#p59' }));
    const before = machineWrites;
    const textarea = container.querySelector<HTMLTextAreaElement>('.draft textarea');
    expect(textarea).not.toBeNull();
    act(() => {
      column.scrollTop = 900;
    });
    act(() => {
      fireEvent.keyDown(textarea as HTMLTextAreaElement, { key: 'ArrowDown' });
    });
    await pause(200);
    expect(machineWrites).toBeGreaterThan(before);
  });

  for (const [name, protectedKey] of PROTECTED) {
    it(`keeps settling when the reader presses ${name}`, async () => {
      const { container, column } = await mountTall();
      let machineWrites = 0;
      const apply = Element.prototype.scrollTo as (this: Element, options: ScrollToOptions) => void;
      column.scrollTo = ((options?: ScrollToOptions) => {
        if (options && typeof options === 'object' && options.behavior !== undefined) machineWrites += 1;
        apply.call(column, options as ScrollToOptions);
      }) as typeof column.scrollTo;
      act(() => setState({ selectedRef: '01-one#p59' }));
      const before = machineWrites;
      act(() => {
        column.scrollTop = 900;
      });
      act(() => protectedKey(column, container));
      await pause(200);
      expect(machineWrites).toBeGreaterThan(before);
    });
  }
});

describe('a column that has no size yet, and a column that changes width', () => {
  it('windows a column that starts with no size in a laid-out document, and fills it when it gains one', async () => {
    installViewport();
    sizeDocument(800);
    sizeColumn(0);
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = columnAt(view.container, 1);
    expect(column.classList.contains('is-windowed')).toBe(true);
    expect(column.querySelector('.gwin')).not.toBeNull();
    expect(column.querySelectorAll('.ggroup')).toHaveLength(0);
    expect(column.querySelectorAll('.gcard').length).toBe(0);

    sizeColumn(400);
    await act(async () => {
      fireResize(column);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(column.querySelectorAll('.gcard[data-ref]').length).toBeGreaterThan(0);
    expect(column.querySelectorAll('.gcard[data-ref]').length).toBeLessThan(30);
  });

  it('keeps a windowed column windowed when its height falls back to zero', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    sizeColumn(0);
    await act(async () => {
      fireEvent(window, new Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(column.classList.contains('is-windowed')).toBe(true);
    expect(column.querySelectorAll('.ggroup')).toHaveLength(0);
    expect(column.querySelector('.gwin')).not.toBeNull();
  });

  it('re-measures the rows when the column changes width, keeping the gaps the cards really have', async () => {
    installViewport();
    setFiles(longSpec(60));
    const refs = getState().spec.sections.map((section) => section.ref);
    sizeCards(new Map(refs.map((ref) => [ref, 120])));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    await settleMeasured(view.container);
    await pause(200);
    expectRowSpacing(column, 120);

    sizeColumn(400, 240);
    await act(async () => {
      fireResize(column);
    });
    expect(column.classList.contains('is-windowed')).toBe(true);
    expectRowSpacing(column, 120);

    sizeCards(new Map(refs.map((ref) => [ref, 170])));
    sizeColumn(400, 220);
    await act(async () => {
      fireResize(column);
    });
    expectRowSpacing(column, 170);
  });

  it('ignores a width report of zero instead of caching rows measured at no width', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = await expectWindowed(view.container);
    const list = column.querySelector<HTMLElement>('.gwin');
    if (!list) throw new Error('no windowed list');
    setScroll(column, 2500);
    await settle(view.container);
    setScroll(column, 0);
    await settle(view.container);
    const before = parseFloat(list.style.height);
    sizeColumn(400, 0);
    await act(async () => {
      fireResize(column);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(parseFloat(list.style.height)).toBe(before);
  });
});
