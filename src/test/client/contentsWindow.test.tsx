import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashText, type SpecFileData } from '../../core';
import { LEGACY_HANDLED_KEY, LEGACY_KEY } from '../../lib/legacy';
import { Contents } from '../../features/contents/Contents';
import { getState, resetState, setFiles, setState } from '../../store/store';

const mocks = vi.hoisted(() => ({ createChapter: vi.fn() }));

vi.mock('../../store/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/actions')>()),
  createChapter: mocks.createChapter,
}));

const VIEW = 600;
const WIDTH = 800;
const CHAPTERS = 12;
const SECTIONS = 20;
const PER_CHAPTER = SECTIONS + 1;
const ROWS = CHAPTERS * PER_CHAPTER;

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const heightAt = (index: number): number => 26 + ((index * 29) % 14);
const chapterRowIndex = (chapter: number): number => chapter * PER_CHAPTER;
const sectionRowIndex = (chapter: number, section: number): number => chapter * PER_CHAPTER + 1 + section;
const sectionRef = (chapter: number, section: number): string => `${String(chapter).padStart(2, '0')}-toc#c${chapter}-s${section}`;

function generated(): SpecFileData[] {
  return Array.from({ length: CHAPTERS }, (_, chapter) => {
    const parts = [`# Chapter ${chapter}`];
    for (let section = 0; section < SECTIONS; section++) {
      parts.push('', `## Section ${chapter}-${section} <!-- section:id="c${chapter}-s${section}" -->`, '', `Words in section ${chapter}-${section}.`);
    }
    return file(`${String(chapter).padStart(2, '0')}-toc.md`, parts.join('\n'));
  });
}

interface Geometry {
  restore(): void;
  size(height: number, width?: number): void;
  resize(target: Element): void;
}

interface Viewport {
  height: number;
  width: number;
  page: number;
}

interface FakeObserver {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
}

let viewport: Viewport = { height: VIEW, width: WIDTH, page: 0 };
let observers: FakeObserver[] = [];

function rect(top: number, height: number, width = WIDTH): DOMRect {
  return { top, left: 0, bottom: top + height, right: width, width, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function deliver(observer: FakeObserver, target: Element): void {
  const index = target instanceof HTMLElement ? target.dataset.contentsRow : undefined;
  const blockSize = index === undefined ? viewport.height : heightAt(Number(index));
  queueMicrotask(() => {
    observer.callback(
      [{ target, borderBoxSize: [{ blockSize, inlineSize: viewport.width }] } as unknown as ResizeObserverEntry],
      observer as unknown as ResizeObserver
    );
  });
}

function installGeometry(options: { height?: number; width?: number; page?: number } = {}): Geometry {
  viewport = { height: options.height ?? VIEW, width: options.width ?? WIDTH, page: options.page ?? 0 };
  observers = [];
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
  const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!;
  const bounds = Element.prototype.getBoundingClientRect;
  const observer = globalThis.ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const index = this.dataset?.contentsRow;
      return index === undefined ? offsetHeight.get!.call(this) : heightAt(Number(index));
    },
  });
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      if (this.classList.contains('contents-scroll')) return viewport.height;
      if (this === document.documentElement) return viewport.page;
      return clientHeight.get!.call(this);
    },
  });
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('contents-scroll') || this.classList.contains('contents-list') ? viewport.width : clientWidth.get!.call(this);
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest<HTMLElement>('.contents-scroll');
    const scrollTop = box?.scrollTop ?? 0;
    if (this.classList.contains('contents-scroll')) return rect(0, viewport.height, viewport.width);
    if (this.classList.contains('contents-list')) {
      const height = Number.parseFloat((this as HTMLElement).style.height || '0');
      return rect(-scrollTop, height, viewport.width);
    }
    const row = this.classList.contains('contents-row') ? (this as HTMLElement) : this.closest<HTMLElement>('[data-contents-row]');
    if (row) {
      const offset = /translateY\(([-\d.]+)px\)/.exec(row.style.transform);
      return rect(-scrollTop + Number(offset?.[1] ?? 0), heightAt(Number(row.dataset.contentsRow)));
    }
    return bounds.call(this);
  };
  globalThis.ResizeObserver = class {
    readonly callback: ResizeObserverCallback;
    readonly targets = new Set<Element>();
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.push(this as unknown as FakeObserver);
    }
    observe(target: Element): void {
      this.targets.add(target);
      if (target instanceof HTMLElement && target.classList.contains('contents-row')) deliver(this as unknown as FakeObserver, target);
    }
    unobserve(target: Element): void {
      this.targets.delete(target);
    }
    disconnect(): void {
      this.targets.clear();
    }
  } as unknown as typeof ResizeObserver;
  return {
    restore() {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
      Object.defineProperty(Element.prototype, 'clientHeight', clientHeight);
      Object.defineProperty(Element.prototype, 'clientWidth', clientWidth);
      Element.prototype.getBoundingClientRect = bounds;
      globalThis.ResizeObserver = observer;
    },
    size(height: number, width?: number) {
      viewport = { ...viewport, height, width: width ?? viewport.width };
    },
    resize(target: Element) {
      for (const candidate of observers) if (candidate.targets.has(target)) deliver(candidate, target);
    },
  };
}

function scrollable(box: HTMLElement): HTMLElement {
  let top = 0;
  const total = () => Number.parseFloat(box.querySelector<HTMLElement>('.contents-list')?.style.height || '0');
  const max = () => Math.max(0, total() - viewport.height);
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => top,
    set(value: number) {
      top = Math.max(0, Math.min(value, max()));
      box.dispatchEvent(new Event('scroll'));
    },
  });
  box.scrollTo = ((options: ScrollToOptions | number) => {
    const next = typeof options === 'number' ? options : options.top;
    if (typeof next === 'number') box.scrollTop = next;
  }) as HTMLElement['scrollTo'];
  return box;
}

async function settle(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function still<T extends HTMLElement>(find: () => T | null, ms = 6000): Promise<T | null> {
  const started = Date.now();
  let last = Number.NaN;
  let unchanged = 0;
  while (Date.now() - started < ms) {
    await settle(40);
    const element = find();
    if (!element) continue;
    const top = element.getBoundingClientRect().top;
    if (Math.abs(top - last) < 0.5) unchanged++;
    else unchanged = 0;
    last = top;
    if (unchanged >= 2) return element;
  }
  return find();
}

function open(files = generated(), readOnly = false): { container: HTMLElement; box: HTMLElement } {
  resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: true, marginOpen: false });
  setFiles(files);
  const view = render(<Contents readOnly={readOnly} />);
  const box = scrollable(view.container.querySelector<HTMLElement>('.contents-scroll')!);
  return { container: view.container, box };
}

function rowItems(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-contents-row]')].sort(
    (a, b) => Number(a.dataset.contentsRow) - Number(b.dataset.contentsRow)
  );
}

function itemOfRow(container: HTMLElement, index: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-contents-row="${index}"] [role="treeitem"]`);
}

function rowTop(container: HTMLElement, index: number): number | null {
  const row = container.querySelector<HTMLElement>(`[data-contents-row="${index}"]`);
  return row ? row.getBoundingClientRect().top : null;
}

let geometry: Geometry | null = null;

beforeEach(() => {
  geometry = installGeometry();
  mocks.createChapter.mockReset();
});

afterEach(() => {
  cleanup();
  geometry?.restore();
  geometry = null;
  localStorage.clear();
});

describe('the contents column draws only the rows near its viewport', () => {
  it('mounts the rows around the viewport and no others, at any scroll position', async () => {
    const { container, box } = open();
    expect(container.querySelector('.contents-list')).toHaveClass('is-windowed');
    for (const position of [0, 200, 2000, 5000]) {
      await act(async () => {
        box.scrollTop = position;
      });
      const all = rowItems(container);
      const indexes = all.map((row) => Number(row.dataset.contentsRow));
      expect(indexes).toContain(0);
      const rows = all.filter((row) => Number(row.dataset.contentsRow) !== 0);
      const range = rows.map((row) => Number(row.dataset.contentsRow));
      expect(rows.length).toBeGreaterThan(0);
      expect(range.length).toBeLessThan(40);
      expect(range).toEqual(Array.from({ length: range.length }, (_, offset) => range[0] + offset));
      for (let at = 1; at < rows.length; at++) {
        expect(rows[at].getBoundingClientRect().top).toBeCloseTo(rows[at - 1].getBoundingClientRect().bottom, 5);
      }
      expect(rows.filter((row) => row.getBoundingClientRect().bottom <= 0).length).toBeLessThanOrEqual(9);
      expect(rows.filter((row) => row.getBoundingClientRect().top >= VIEW).length).toBeLessThanOrEqual(9);
      if (range[0] > 1) expect(rows[0].getBoundingClientRect().bottom).toBeLessThanOrEqual(0);
      if (range[range.length - 1] < ROWS - 1) expect(rows[rows.length - 1].getBoundingClientRect().top).toBeGreaterThanOrEqual(VIEW);
    }
  }, 30_000);

  it('draws every row when the column cannot be measured, as before', () => {
    geometry?.restore();
    geometry = null;
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: true, marginOpen: false });
    setFiles([file('01-small.md', ['# One', '', '## A', '', 'A.', '', '### A1', '', 'A1.'].join('\n'))]);
    const view = render(<Contents readOnly={false} />);
    expect(view.container.querySelectorAll('[role="treeitem"]')).toHaveLength(3);
    expect(view.container.querySelector('.contents-list')).not.toHaveClass('is-windowed');
  });

  it('keeps the tree semantics for every row it draws', async () => {
    const { container } = open();
    expect(screen.getByRole('tree', { name: 'Chapters and sections' })).toBeInTheDocument();
    const first = itemOfRow(container, 0)!;
    expect(first).toHaveAttribute('role', 'treeitem');
    expect(first).toHaveAttribute('aria-level', '1');
    expect(first).toHaveAttribute('aria-posinset', '1');
    expect(first).toHaveAttribute('aria-setsize', String(CHAPTERS));
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(first).toHaveAttribute('aria-selected', 'false');
    const section = itemOfRow(container, sectionRowIndex(0, 0))!;
    expect(section).toHaveAttribute('aria-level', '2');
    expect(section).toHaveAttribute('aria-posinset', '1');
    expect(section).toHaveAttribute('aria-setsize', String(SECTIONS));
    expect(section).not.toHaveAttribute('aria-expanded');

    act(() => setState({ selectedRef: sectionRef(0, 0) }));
    expect(itemOfRow(container, sectionRowIndex(0, 0))).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector(`[data-contents-row="${sectionRowIndex(0, 0)}"] [data-slot="tree-label"]`)).toHaveAttribute('data-selected');

    const nested = [
      file('01-one.md', ['# One', '', '## Parent', '', 'P.', '', '### Child', '', 'C.'].join('\n')),
    ];
    cleanup();
    const again = open(nested);
    const parent = itemOfRow(again.container, 1)!;
    const child = itemOfRow(again.container, 2)!;
    expect(parent).toHaveAttribute('aria-posinset', '1');
    expect(parent).toHaveAttribute('aria-setsize', '1');
    expect(parent).toHaveAttribute('aria-level', '2');
    expect(child).toHaveAttribute('aria-level', '3');
    expect(child).toHaveAttribute('aria-posinset', '1');
    expect(child).toHaveAttribute('aria-setsize', '1');
    expect(child).not.toHaveAttribute('aria-expanded');
  });

  it('keeps the selected row mounted while it is out of view', async () => {
    const { container, box } = open();
    act(() => setState({ selectedRef: sectionRef(9, 4) }));
    await act(async () => {
      box.scrollTop = 0;
    });
    expect(itemOfRow(container, sectionRowIndex(9, 4))).not.toBeNull();
  });

  it('keeps the focused row mounted when it scrolls away', async () => {
    const { container, box } = open();
    const index = sectionRowIndex(1, 2);
    expect(container.querySelector(`[data-contents-row="${index}"]`)).not.toBeNull();
    expect(container.querySelector('[data-contents-row="25"]')).not.toBeNull();
    act(() => itemOfRow(container, index)!.focus());
    expect(document.activeElement).toBe(itemOfRow(container, index));
    await act(async () => {
      box.scrollTop = 3000;
    });
    expect(container.querySelector('[data-contents-row="25"]')).toBeNull();
    expect(document.activeElement).toBe(itemOfRow(container, index));
    expect(container.querySelector(`[data-contents-row="${index}"]`)).not.toBeNull();
  });

  it('keeps a chapter being renamed mounted while it is out of view', async () => {
    const user = userEvent.setup();
    const { container, box } = open();
    await act(async () => {
      box.scrollTop = 1500;
    });
    const chapter = [...container.querySelectorAll<HTMLElement>('[data-contents-row]')].find((row) =>
      row.querySelector('[role="treeitem"]')?.getAttribute('aria-level') === '1'
    )!;
    const index = Number(chapter.dataset.contentsRow);
    await user.click(chapter.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!);
    await user.click(screen.getByRole('menuitem', { name: 'Rename file' }));
    expect((screen.getByLabelText('Chapter file name') as HTMLInputElement).value).toMatch(/\.md$/);
    await act(async () => {
      box.scrollTop = 0;
    });
    expect(container.querySelector(`[data-contents-row="${index}"] input[aria-label="Chapter file name"]`)).not.toBeNull();
  }, 30_000);
});

describe('the contents column keeps its behaviour while it draws only the rows near the viewport', () => {
  async function waitFocused(container: HTMLElement, index: number): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < 15_000) {
      await settle(40);
      if (document.activeElement === itemOfRow(container, index)) return;
    }
    expect(document.activeElement).toBe(itemOfRow(container, index));
  }

  async function land(container: HTMLElement, index: number): Promise<void> {
    await waitFocused(container, index);
    await still(() => itemOfRow(container, index));
  }

  it('moves the keyboard into rows that are not drawn, and scrolls them into view', async () => {
    const user = userEvent.setup();
    const { container } = open();
    const first = itemOfRow(container, 0)!;
    first.focus();
    expect(first).toHaveAttribute('tabindex', '0');

    await user.keyboard('{End}');
    await land(container, ROWS - 1);
    const lastTop = rowTop(container, ROWS - 1)!;
    expect(lastTop).toBeGreaterThanOrEqual(0);
    expect(lastTop).toBeLessThan(VIEW);

    await user.keyboard('{ArrowUp}');
    await land(container, ROWS - 2);

    await user.keyboard('{Home}');
    await land(container, 0);
    expect(itemOfRow(container, 0)).toHaveAttribute('tabindex', '0');
  }, 30_000);

  it('walks the rows with the arrows, one row per press', async () => {
    const user = userEvent.setup();
    const { container } = open();
    const start = sectionRowIndex(0, 0);
    act(() => itemOfRow(container, start)!.focus());
    for (let press = 1; press <= 6; press++) {
      await user.keyboard('{ArrowDown}');
      await land(container, start + press);
      expect(itemOfRow(container, start + press)).toHaveAttribute('tabindex', '0');
    }
  }, 30_000);

  it('collapses and expands a chapter from the keyboard and from its indicator', async () => {
    const user = userEvent.setup();
    const { container } = open();
    const chapter = itemOfRow(container, chapterRowIndex(0))!;
    act(() => chapter.focus());
    await user.keyboard('{ArrowLeft}');
    expect(itemOfRow(container, chapterRowIndex(0))).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Section 0-0')).toBeNull();
    await user.keyboard('{ArrowRight}');
    expect(itemOfRow(container, chapterRowIndex(0))).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Section 0-0')).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    await land(container, sectionRowIndex(0, 0));

    await user.click(itemOfRow(container, chapterRowIndex(0))!.querySelector('[data-slot="tree-indicator"]')!);
    expect(itemOfRow(container, chapterRowIndex(0))).toHaveAttribute('aria-expanded', 'false');
    await user.click(itemOfRow(container, chapterRowIndex(0))!.querySelector('[data-slot="tree-indicator"]')!);
    expect(itemOfRow(container, chapterRowIndex(0))).toHaveAttribute('aria-expanded', 'true');
  }, 30_000);

  it('selects the focused row with Enter, and scrolls a selection made elsewhere into view', async () => {
    const user = userEvent.setup();
    const { container } = open();
    act(() => itemOfRow(container, sectionRowIndex(0, 1))!.focus());
    await user.keyboard('{Enter}');
    expect(getState().selectedRef).toBe(sectionRef(0, 1));
    expect(container.querySelector(`[data-contents-row="${sectionRowIndex(0, 1)}"] [data-slot="tree-label"]`)).toHaveAttribute('data-selected');

    const far = sectionRef(9, 4);
    act(() => setState({ selectedRef: far }));
    const item = await still(() => itemOfRow(container, sectionRowIndex(9, 4)));
    expect(item).not.toBeNull();
    const top = rowTop(container, sectionRowIndex(9, 4))!;
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThan(VIEW);
    expect(container.querySelector(`[data-contents-row="${sectionRowIndex(9, 4)}"] [data-slot="tree-label"]`)).toHaveAttribute('data-selected');
  }, 30_000);

  it('jumps to an item by typing its first letters', async () => {
    const user = userEvent.setup({ delay: null });
    const files = Array.from({ length: 12 }, (_, chapter) => {
      const parts = [`# Alpha${chapter}`];
      for (let section = 0; section < 20; section++) {
        parts.push('', `## Sec${chapter}x${section} <!-- section:id="c${chapter}-s${section}" -->`, '', 'Words.');
      }
      return file(`${String(chapter).padStart(2, '0')}-toc.md`, parts.join('\n'));
    });
    const { container } = open(files);
    const index = sectionRowIndex(7, 1);
    expect(container.querySelector(`[data-contents-row="${index}"]`)).toBeNull();
    act(() => itemOfRow(container, 0)!.focus());
    await user.keyboard('Sec7x1');
    await land(container, index);
    expect(container.querySelector(`[data-contents-row="${index}"]`)).not.toBeNull();
  }, 30_000);

  it('marks the reading position and the runs of the rows it draws', async () => {
    const { container } = open();
    const ref = sectionRef(6, 3);
    act(() => setState({ selectedRef: ref }));
    await still(() => itemOfRow(container, sectionRowIndex(6, 3)));
    act(() => setState({ selectedRef: null, viewRef: ref }));
    expect(container.querySelector(`[data-contents-row="${sectionRowIndex(6, 3)}"] [data-slot="tree-label"]`)).toHaveAttribute('data-here', 'true');

    act(() =>
      setState({
        runs: [
          { id: 'r1', sectionRef: sectionRef(6, 4), status: 'running', createdAt: '2026-11-15T10:00:00.000Z' },
          { id: 'r2', sectionRef: sectionRef(6, 4), status: 'succeeded', createdAt: '2026-11-15T10:05:00.000Z' },
        ] as never,
      })
    );
    await still(() => container.querySelector<HTMLElement>(`[data-contents-row="${sectionRowIndex(6, 4)}"] .contents-count`));
    const count = container.querySelector(`[data-contents-row="${sectionRowIndex(6, 4)}"] .contents-count`)!;
    expect(count.textContent).toBe('2');
    expect(count.querySelector('.ui-dot[data-run="running"]')).not.toBeNull();

    act(() => setState({ viewRef: sectionRef(6, 3) }));
    await act(async () => {
      itemOfRow(container, chapterRowIndex(6))!.querySelector<HTMLElement>('[data-slot="tree-indicator"]')!.click();
    });
    expect(container.querySelector(`[data-contents-row="${chapterRowIndex(6)}"] [data-slot="tree-label"]`)).toHaveAttribute('data-here', 'true');
  }, 30_000);

  it('opens the new-chapter form and sends the title it was given', async () => {
    const user = userEvent.setup();
    const { container } = open();
    act(() => itemOfRow(container, 0)!.focus());
    await act(async () => {
      container.querySelector('.contents-scroll')!.scrollTop = 0;
    });
    await user.click(screen.getByRole('button', { name: 'New chapter' }));
    await user.type(screen.getByLabelText('New chapter title'), 'A new chapter{Enter}');
    expect(mocks.createChapter).toHaveBeenCalledWith('A new chapter');
    expect(screen.queryByLabelText('New chapter title')).toBeNull();
  }, 30_000);

  it('offers the first-version import above the list, drawn or not', () => {
    const legacy = { title: 'Recovered plan', cards: { a: { id: 'a', title: 'One', body: 'Words.', parentId: null, order: 0 } } };
    localStorage.setItem(LEGACY_KEY, JSON.stringify(legacy));
    const { container } = open();
    expect(container.querySelector('.contents-legacy')).not.toBeNull();
    expect(screen.getByText(/Recovered plan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(container.querySelector('.contents-legacy')).toBeNull();
    expect(localStorage.getItem(LEGACY_HANDLED_KEY)).not.toBeNull();
  });
});

describe('the contents column holds its window and its place under review', () => {
  it('never pins an index past the rows when a collapse shrinks the outline under the focus', () => {
    const rows = (count: number, prefix: string) => Array.from({ length: count }, (_, at) => [`## ${prefix}${at}`, '', 'Words.'].flat());
    const files = [
      file('01-a.md', ['# A', '', ...rows(8, 'A')].join('\n')),
      file('02-b.md', ['# B', '', ...rows(4, 'B')].join('\n')),
    ];
    const { container } = open(files);
    const focused = 13;
    act(() => itemOfRow(container, focused)!.focus());
    expect(document.activeElement).toBe(itemOfRow(container, focused));
    fireEvent.click(container.querySelector('[data-contents-row="0"] [data-slot="tree-indicator"]')!);
    expect(itemOfRow(container, 0)).toHaveAttribute('aria-expanded', 'false');
    const active = document.activeElement;
    expect(active).not.toBe(document.body);
    expect(active?.closest('[data-contents-row]')?.textContent).toContain('B3');
  }, 30_000);

  it('keeps the roving tab stop drawn when it scrolls out of view', async () => {
    const { container, box } = open();
    await act(async () => {
      box.scrollTop = 1200;
    });
    const stop = container.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    expect(stop).not.toBeNull();
    expect(stop!.closest('[data-contents-row]')).not.toBeNull();
  });

  it('omits aria-expanded where nothing can be opened', () => {
    const files = [
      file('01-one.md', ['# One', '', '## Parent', '', 'P.', '', '### Child', '', 'C.'].join('\n')),
      file('02-empty.md', ['---', 'title: Empty chapter', '---', '', 'Words with no headings.'].join('\n')),
    ];
    const { container } = open(files);
    const parent = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent?.includes('Parent'))!;
    expect(parent).toHaveAttribute('aria-level', '2');
    expect(parent).not.toHaveAttribute('aria-expanded');
    const empty = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent?.includes('Empty chapter'))!;
    expect(empty).not.toHaveAttribute('aria-expanded');
    const chapter = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.getAttribute('aria-level') === '1')!;
    expect(chapter).toHaveAttribute('aria-expanded');
  });

  it('wraps each tree item in a presentational row', () => {
    const { container } = open();
    const rows = container.querySelectorAll('[data-contents-row]');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toHaveAttribute('role', 'none');
  });

  it('stays windowed when the page is laid out but the column is briefly empty', async () => {
    geometry?.restore();
    geometry = installGeometry({ page: 800, height: 0 });
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: true, marginOpen: false });
    setFiles(generated());
    const view = render(<Contents readOnly={false} />);
    const box = scrollable(view.container.querySelector<HTMLElement>('.contents-scroll')!);
    expect(view.container.querySelector('.contents-list')).toHaveClass('is-windowed');
    expect(view.container.querySelectorAll('[data-contents-row]').length).toBeLessThan(40);
    geometry.size(VIEW);
    geometry.resize(box);
    await settle(120);
    expect(view.container.querySelectorAll('[data-contents-row]').length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('[data-contents-row]').length).toBeLessThan(40);
  }, 30_000);

  it('never draws every row again after the column empties', async () => {
    const { container, box } = open();
    geometry!.size(0);
    geometry!.resize(box);
    await settle(80);
    expect(container.querySelector('.contents-list')).toHaveClass('is-windowed');
    expect(container.querySelectorAll('[data-contents-row]').length).toBeLessThan(40);
  });

  it('keeps the measured row gaps when the column width changes under the rows', async () => {
    const { container, box } = open();
    const list = () => container.querySelector<HTMLElement>('.contents-list')!;
    const gaps = () => {
      const rows = [...container.querySelectorAll<HTMLElement>('.contents-row')].sort(
        (a, b) => Number(a.dataset.contentsRow) - Number(b.dataset.contentsRow)
      );
      return rows.slice(1).map((row, at) => row.getBoundingClientRect().top - rows[at].getBoundingClientRect().bottom);
    };
    expect(gaps().every((gap) => Math.abs(gap) < 0.5)).toBe(true);
    await settle(220);
    geometry!.size(VIEW, 500);
    geometry!.resize(box);
    geometry!.resize(list());
    await settle(80);
    expect(list().getBoundingClientRect().width).toBe(500);
    expect(gaps().every((gap) => Math.abs(gap) < 0.5)).toBe(true);
  });
});

describe('the contents outline under review, again', () => {
  it('gives a chapter that only has its title no expander and no branch', () => {
    const { container } = open([file('01-solo.md', ['# Solo Chapter', '', 'Just prose.'].join('\n'))]);
    const chapter = itemOfRow(container, 0)!;
    expect(chapter).toHaveAttribute('aria-level', '1');
    expect(chapter).not.toHaveAttribute('aria-expanded');
    expect(chapter).not.toHaveAttribute('data-branch');
    expect(chapter.querySelector('[data-slot="tree-indicator"]')).toBeNull();
    cleanup();
    const other = open([file('01-two.md', ['# Two', '', '## Child', '', 'Words.'].join('\n'))]);
    const withChild = itemOfRow(other.container, 0)!;
    expect(withChild).toHaveAttribute('aria-expanded', 'true');
    expect(withChild).toHaveAttribute('data-branch');
    expect(withChild.querySelector('[data-slot="tree-indicator"]')).not.toBeNull();
  });
});
