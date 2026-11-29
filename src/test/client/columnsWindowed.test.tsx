import '@testing-library/jest-dom/vitest';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { hashText, type Run, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { alignmentTargets } from '../../lib/columns';
import { move, moveInColumn } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';

vi.mock('../../store/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../store/actions')>();
  return { ...original, dropSection: vi.fn(async () => true) };
});

import { dropSection } from '../../store/actions';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';

const COLUMN_HEIGHT = 400;
const COLUMN_WIDTH = 300;
const CANVAS_WIDTH = 600;
const OVERSCAN = 4;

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
  let sum = 0;
  for (const letter of ref) sum += letter.charCodeAt(0);
  return 80 + (sum % 3) * 20;
}

function contentHeight(element: Element | null): number {
  if (!element) return 0;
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

function installViewport(): void {
  resetSaved();
  override(window, 'innerHeight', { value: 800, writable: true });
  override(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      if (this.classList.contains('gcol')) return COLUMN_HEIGHT;
      if (this.classList.contains('grow')) return rowPad(this) + contentHeight(this.firstElementChild);
      return contentHeight(this);
    },
  });
  override(Element.prototype, 'clientHeight', {
    get(this: Element) {
      return this.classList.contains('gcol') ? COLUMN_HEIGHT : 0;
    },
  });
  override(Element.prototype, 'clientWidth', {
    get(this: Element) {
      if (this.classList.contains('gcanvas')) return CANVAS_WIDTH;
      return this.classList.contains('gcol') ? COLUMN_WIDTH : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetWidth', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? COLUMN_WIDTH : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetLeft', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? Number(this.dataset.depth ?? 0) * COLUMN_WIDTH : 0;
    },
  });
  override(Element.prototype, 'scrollTop', {
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrollTops.set(this, Math.max(0, value));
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
    },
  });
  override(Element.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      if (this.classList.contains('gcol')) {
        return rectOf(Number((this as HTMLElement).dataset.depth ?? 0) * COLUMN_WIDTH, 0, COLUMN_WIDTH, COLUMN_HEIGHT);
      }
      if (this.classList.contains('gcanvas')) return rectOf(0, 0, CANVAS_WIDTH, COLUMN_HEIGHT);
      const row = this.closest?.('.grow');
      if (row instanceof HTMLElement) {
        const col = row.closest('.gcol');
        const top = parseFloat(row.style.top) || 0;
        return rectOf(0, top + rowPad(row) - (col?.scrollTop ?? 0), COLUMN_WIDTH, contentHeight(this));
      }
      const col = this.closest?.('.gcol');
      if (col) return rectOf(0, -col.scrollTop, COLUMN_WIDTH, contentHeight(this));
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

function expectWindowed(container: HTMLElement, depth = 1): HTMLElement {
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

async function settle(container: HTMLElement): Promise<void> {
  for (let pass = 0; pass < 8; pass++) {
    await act(async () => {
      for (const column of columnsOf(container)) fireEvent.scroll(column);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

function setScroll(column: HTMLElement, top: number): void {
  act(() => {
    column.scrollTop = top;
    fireEvent.scroll(column);
  });
}

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  vi.mocked(api.writeFile).mockReset();
  vi.mocked(dropSection).mockClear();
  vi.mocked(api.writeFile).mockImplementation(async (body) => ({
    file: { path: body.path, content: body.content, hash: hashText(body.content), mtimeMs: 0 },
  }));
  Element.prototype.setPointerCapture = () => {};
});

afterEach(() => {
  getState().editSession?.actor.send({ type: 'CLOSE' });
  cleanup();
  restoreViewport();
  vi.unstubAllGlobals();
});

describe('a sized column draws only the rows near its viewport', () => {
  it('windows every column once the viewport has a size, and keeps the unmeasured tree otherwise', () => {
    setFiles(longSpec(60));
    const unmeasured = render(<ColumnsView readOnly={false} />);
    expect(unmeasured.container.querySelector('.is-windowed')).toBeNull();
    expect(unmeasured.container.querySelector('.gwin')).toBeNull();
    expect(unmeasured.container.querySelectorAll('.gcard[data-ref]')).toHaveLength(61);
    unmeasured.unmount();

    installViewport();
    const windowed = render(<ColumnsView readOnly={false} />);
    expectWindowed(windowed.container);
    for (const column of columnsOf(windowed.container)) expect(column.classList.contains('is-windowed')).toBe(true);
    expect(columnAt(windowed.container, 1).querySelectorAll('.gcard[data-ref]').length).toBeLessThan(30);
    expect(windowed.container.querySelector('[data-ref="01-one#s59"]')).toBeNull();
  });

  it('keeps the mounted rows covering the viewport plus overscan at any scroll position', async () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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
    const column = expectWindowed(view.container);
    setScroll(column, 0);
    const row = rowOf(view.container, '01-one#s40');
    expect(row).not.toBeNull();
    expect(rowTop(row as HTMLElement)).toBeGreaterThan(COLUMN_HEIGHT);
    expect(column.querySelector('[data-ref="01-one#s40"]')).toHaveAttribute('data-light', 'selected');
  });

  it('keeps the card being edited, with its editor, mounted when the column scrolls away', () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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

  it('keeps the dragged card mounted when the column scrolls away from it', () => {
    installViewport();
    setFiles(longSpec(60));
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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

  it('keeps the row holding the focused element mounted, and lets it go once focus leaves', () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ runs: [runOn('01-one#s2')] });
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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
    expectWindowed(view.container);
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
    expectWindowed(view.container);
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
  it('aims at a card that scrolls into view under the pointer during a drag', () => {
    installViewport();
    setFiles(longSpec(60));
    document.elementFromPoint = () => document.querySelector('[data-ref="01-one#s59"] .gcard-head');
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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
    const column = expectWindowed(view.container, 2);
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

  it('drops a card onto a card in another column, with the ghost naming the place', () => {
    installViewport();
    setFiles(longSpec(60));
    document.elementFromPoint = () => document.querySelector('[data-ref="01-one#one"] .gcard-head');
    const view = render(<ColumnsView readOnly={false} />);
    const column = expectWindowed(view.container);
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
    expect(vi.mocked(dropSection).mock.calls[0].slice(0, 2)).toEqual(['01-one#s0', '01-one#one']);
  });

  it('moves the selection with the keyboard and keeps the new card in view', async () => {
    installViewport();
    setFiles(longSpec(60));
    setState({ selectedRef: '01-one#s0' });
    const view = render(<ColumnsView readOnly={false} />);
    expectWindowed(view.container);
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
    expectWindowed(view.container);
    await settle(view.container);
    expect(view.container.querySelector('[data-ref="01-one#s2"]')).toHaveAttribute('data-light', 'selected');
    expect(view.container.querySelector('[data-ref="01-one#one"]')).toHaveAttribute('data-light', 'within');
  });

  it('opens the chapter raw text from its opening card', () => {
    installViewport();
    setFiles([file('01-one.md', ['Opening words.', '', '# One', '', '## Alpha', '', 'A body.'].join('\n'))]);
    const view = render(<ColumnsView readOnly={false} />);
    expectWindowed(view.container, 0);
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
    expectWindowed(view.container);
    await settle(view.container);
    expect(view.container.querySelector('[data-ref="01-one#alpha"]')).toHaveAttribute('data-light', 'selected');
    expect(view.container.querySelector('[data-ref="01-one#beta"]')).toHaveAttribute('data-light', 'near');
    const trail = view.getByRole('navigation', { name: 'Path to the selected section' });
    expect(within(trail).getAllByRole('button').map((item) => item.textContent)).toEqual(['One', 'Alpha']);
    view.unmount();

    const reading = render(<ColumnsView readOnly />);
    expectWindowed(reading.container);
    await settle(reading.container);
    expect(reading.container.querySelector('.gcard-grip')).toBeNull();
    expect(reading.container.querySelector('.gslot')).toBeNull();
    expect(reading.container.querySelector('.gadd-first')).toBeNull();
  });
});

describe('the card itself is the same in both column modes', () => {
  it('keeps the selected card’s markup byte for byte', () => {
    setFiles([file('01-one.md', ['# One', '', '## Alpha', '', 'A body.', '', '## Beta', '', 'B body.'].join('\n'))]);
    setState({ selectedRef: '01-one#alpha' });
    const normalized = (html: string | undefined) => html?.replace(/ui-sdk-[A-Za-z0-9_-]+/g, 'ui-sdk-generated');
    const full = render(<ColumnsView readOnly={false} />);
    const before = normalized(full.container.querySelector<HTMLElement>('[data-ref="01-one#alpha"]')?.outerHTML);
    full.unmount();
    installViewport();
    const windowed = render(<ColumnsView readOnly={false} />);
    expectWindowed(windowed.container);
    const after = normalized(windowed.container.querySelector<HTMLElement>('[data-ref="01-one#alpha"]')?.outerHTML);
    expect(after).toBe(before);
    expect(after).not.toBeUndefined();
  });
});
