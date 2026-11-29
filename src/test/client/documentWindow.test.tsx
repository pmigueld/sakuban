import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import { hashText, type SpecFileData, type WriteFileRequest } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn() } };
});

import { api } from '../../api/client';
import { Contents } from '../../features/contents/Contents';
import { DocumentView } from '../../features/document/DocumentView';
import { LinksTab } from '../../features/margin/OtherTabs';
import { QuickSwitcher } from '../../features/shell/QuickSwitcher';
import { useKeyboard } from '../../features/shell/useKeyboard';
import { openRawChapter, redo, select, setStatus, startEditing, undo } from '../../store/actions';
import { getState, resetState, setFiles, setState, useApp } from '../../store/store';

const VIEW = 600;
const WIDTH = 800;
const PAD = 24;
const BOTTOM = 240;

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const CHAPTERS = 12;
const SECTIONS = 20;
const PER_CHAPTER = SECTIONS + 2;
const ROWS = CHAPTERS * PER_CHAPTER;

const heightAt = (index: number): number => 90 + ((index * 53) % 130);

const sectionRef = (chapter: number, section: number): string => `${String(chapter).padStart(2, '0')}-window#c${chapter}-s${section}`;

const sectionRowIndex = (chapter: number, section: number): number => chapter * PER_CHAPTER + 2 + section;

function generated(): SpecFileData[] {
  return Array.from({ length: CHAPTERS }, (_, chapter) => {
    const parts = [`# Chapter ${chapter}`];
    for (let section = 0; section < SECTIONS; section++) {
      const words =
        chapter === 0 && section === 0
          ? 'Words in section 0-0, with [[11-window#c11-s19|the last section]] beside them.'
          : `Words in section ${chapter}-${section}.`;
      parts.push('', `## Section ${chapter}-${section} <!-- section:id="c${chapter}-s${section}" -->`, '', words);
    }
    return file(`${String(chapter).padStart(2, '0')}-window.md`, parts.join('\n'));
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
const scrollWrites = new WeakMap<HTMLElement, { count: number }>();

function writesOf(box: HTMLElement): number {
  return scrollWrites.get(box)?.count ?? 0;
}

function rect(top: number, height: number, width = WIDTH): DOMRect {
  return { top, left: 0, bottom: top + height, right: width, width, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function deliver(observer: FakeObserver, target: Element): void {
  const index = target instanceof HTMLElement ? target.dataset.docRow : undefined;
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
  globalThis.ResizeObserver = class {
    readonly callback: ResizeObserverCallback;
    readonly targets = new Set<Element>();
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.push(this as unknown as FakeObserver);
    }
    observe(target: Element): void {
      this.targets.add(target);
      if (target instanceof HTMLElement && target.classList.contains('doc-row')) deliver(this as unknown as FakeObserver, target);
    }
    unobserve(target: Element): void {
      this.targets.delete(target);
    }
    disconnect(): void {
      this.targets.clear();
    }
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const index = this.dataset?.docRow;
      return index === undefined ? offsetHeight.get!.call(this) : heightAt(Number(index));
    },
  });
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      if (this.classList.contains('doc-scroll')) return viewport.height;
      if (this === document.documentElement) return viewport.page;
      return clientHeight.get!.call(this);
    },
  });
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('doc-scroll') || this.classList.contains('doc-list') ? viewport.width : clientWidth.get!.call(this);
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest<HTMLElement>('.doc-scroll');
    const scrollTop = box?.scrollTop ?? 0;
    if (this.classList.contains('doc-scroll')) return rect(0, viewport.height, viewport.width);
    if (this.classList.contains('doc-list')) {
      const height = Number.parseFloat((this as HTMLElement).style.height || '0');
      return rect(PAD - scrollTop, height, viewport.width);
    }
    if (this.classList.contains('doc-row')) {
      const offset = /translateY\(([-\d.]+)px\)/.exec((this as HTMLElement).style.transform);
      return rect(PAD - scrollTop + Number(offset?.[1] ?? 0), heightAt(Number((this as HTMLElement).dataset.docRow)));
    }
    if (this instanceof HTMLElement && this.dataset.ref) {
      const row = this.closest<HTMLElement>('.doc-row');
      if (row) {
        const offset = /translateY\(([-\d.]+)px\)/.exec(row.style.transform);
        return rect(PAD - scrollTop + Number(offset?.[1] ?? 0), heightAt(Number(row.dataset.docRow)));
      }
    }
    return bounds.call(this);
  };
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
  const counter = { count: 0 };
  scrollWrites.set(box, counter);
  const total = () => Number.parseFloat(box.querySelector<HTMLElement>('.doc-list')?.style.height || '0');
  const max = () => Math.max(0, PAD + total() + BOTTOM - viewport.height);
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => top,
    set(value: number) {
      counter.count++;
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

function spanStart(index: number): number {
  let total = 0;
  for (let i = 0; i < index; i++) total += heightAt(i);
  return total;
}

interface MountedRow {
  index: number;
  top: number;
  bottom: number;
}

function mountedRows(container: HTMLElement): MountedRow[] {
  return [...container.querySelectorAll<HTMLElement>('[data-doc-row]')]
    .map((row) => ({
      index: Number(row.dataset.docRow),
      top: row.getBoundingClientRect().top,
      bottom: row.getBoundingClientRect().bottom,
    }))
    .sort((a, b) => a.index - b.index);
}

async function settle(ms = 600): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function still(row: () => HTMLElement | null, ms = 8000): Promise<HTMLElement | null> {
  const started = Date.now();
  let last = Number.NaN;
  let unchanged = 0;
  while (Date.now() - started < ms) {
    await settle(40);
    const element = row();
    if (!element) continue;
    const top = element.getBoundingClientRect().top;
    if (Math.abs(top - last) < 0.5) unchanged++;
    else unchanged = 0;
    last = top;
    if (unchanged >= 3) return element;
  }
  return row();
}

function open(files = generated(), page: ReactNode = <DocumentView readOnly={false} />): { container: HTMLElement; box: HTMLElement } {
  resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
  setFiles(files);
  const view = render(page);
  const box = scrollable(view.container.querySelector<HTMLElement>('.doc-scroll')!);
  return { container: view.container, box };
}

function KeyboardPage({ readOnly = false }: { readOnly?: boolean }) {
  useKeyboard(readOnly);
  return <DocumentView readOnly={readOnly} />;
}

function LinksPage({ target }: { target: string }) {
  const section = useApp((s) => s.spec.sectionByRef.get(target));
  return (
    <>
      <DocumentView readOnly={false} />
      {section && <LinksTab section={section} />}
    </>
  );
}

async function reveal(ref: string, rowIndex: number, container: HTMLElement): Promise<HTMLElement> {
  act(() => select(ref, { scroll: true }));
  const find = () => container.querySelector<HTMLElement>(`[data-doc-row="${rowIndex}"]`);
  const row = await still(find);
  expect(row, `row ${rowIndex} for ${ref}`).not.toBeNull();
  await settle(80);
  const top = find()!.getBoundingClientRect().top;
  expect(top, `${ref} is in view`).toBeGreaterThanOrEqual(0);
  expect(top, `${ref} is in view`).toBeLessThan(VIEW);
  return find()!;
}

function sectionAtReadingLine(container: HTMLElement): string | null {
  for (const row of container.querySelectorAll<HTMLElement>('[data-doc-row]')) {
    const box = row.getBoundingClientRect();
    if (box.top <= 96 && box.bottom > 96) return row.querySelector<HTMLElement>('section[data-ref]')?.dataset.ref ?? null;
  }
  return null;
}

let geometry: Geometry | null = null;

beforeEach(() => {
  geometry = installGeometry();
  mocked(api.writeFile).mockReset();
  mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));
});

afterEach(() => {
  cleanup();
  geometry?.restore();
  geometry = null;
});

describe('the document draws only the rows near the viewport', () => {
  it('mounts the rows around the viewport and no others, at any scroll position', async () => {
    const { container, box } = open();
    expect(container.querySelector('.doc-list')).toHaveClass('is-windowed');
    for (const position of [0, 500, 4000, 12000, 24000]) {
      await act(async () => {
        box.scrollTop = position;
      });
      const rows = mountedRows(container);
      const indexes = rows.map((row) => row.index);
      expect(indexes.length).toBeGreaterThan(0);
      expect(indexes.length).toBeLessThan(40);
      expect(indexes).toEqual(Array.from({ length: indexes.length }, (_, offset) => indexes[0] + offset));
      for (let at = 1; at < rows.length; at++) expect(rows[at].top).toBeCloseTo(rows[at - 1].bottom, 5);
      expect(rows.filter((row) => row.bottom <= 0).length).toBeLessThanOrEqual(5);
      expect(rows.filter((row) => row.top >= VIEW).length).toBeLessThanOrEqual(5);
      if (indexes[0] > 0) expect(rows[0].bottom).toBeLessThanOrEqual(0);
      if (indexes[indexes.length - 1] < ROWS - 1) expect(rows[rows.length - 1].top).toBeGreaterThanOrEqual(VIEW);
    }
  });

  it('draws every row when the scroller cannot be measured, as before', () => {
    geometry?.restore();
    geometry = null;
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    setFiles([file('01-small.md', ['# One', '', '## A', '', 'A.', '', '## B', '', 'B.'].join('\n'))]);
    const view = render(<DocumentView readOnly={false} />);
    expect(view.container.querySelectorAll('section[data-ref]')).toHaveLength(3);
    expect(view.container.querySelector('.doc-list')).not.toHaveClass('is-windowed');
  });

  it('keeps the size of the page to the rows it has measured and estimates the rest', () => {
    const { container } = open();
    const list = container.querySelector<HTMLElement>('.doc-list')!;
    const total = Number.parseFloat(list.style.height || '0');
    expect(total).toBeGreaterThanOrEqual(ROWS * 90);
    expect(total).toBeLessThanOrEqual(ROWS * 219);
  });

  it('keeps the selected section mounted while it is out of view', () => {
    const { container, box } = open();
    const ref = sectionRef(9, 4);
    const index = sectionRowIndex(9, 4);
    act(() => setState({ selectedRef: ref }));
    act(() => {
      box.scrollTop = 0;
    });
    expect(container.querySelector(`[data-doc-row="${index}"]`)).not.toBeNull();
    expect(getState().selectedRef).toBe(ref);
  });

  it('keeps the section being edited, its editor and its draft mounted out of view', async () => {
    const { container, box } = open();
    const ref = sectionRef(8, 3);
    const index = sectionRowIndex(8, 3);
    act(() => startEditing(ref));
    act(() => {
      box.scrollTop = spanStart(sectionRowIndex(2, 0));
    });
    const row = container.querySelector<HTMLElement>(`[data-doc-row="${index}"]`);
    expect(row).not.toBeNull();
    expect(row!.querySelector('section[data-editing="true"]')).not.toBeNull();
    expect(row!.querySelector('textarea[aria-label="Title"]')).not.toBeNull();
    act(() => getState().editSession?.actor.send({ type: 'CLOSE' }));
  });

  it('keeps the raw chapter editor mounted while its chapter is out of view', () => {
    const { container, box } = open();
    act(() => openRawChapter('09-window'));
    act(() => {
      box.scrollTop = 0;
    });
    expect(container.querySelector('.doc-row textarea[aria-label="Chapter source"]')).not.toBeNull();
    act(() => getState().editSession?.actor.send({ type: 'CLOSE' }));
  });

  it('draws a chapter’s opening words and its first-section button as their own rows', () => {
    const files = [
      file('01-open.md', 'Opening words before any heading.\n\n## Only section <!-- section:id="only" -->\n\nWords.'),
      file('02-empty.md', 'A chapter with no sections at all.'),
    ];
    const { container } = open(files);
    expect(container.querySelector('.doc-row .px-14.pb-2')?.textContent).toContain('Opening words before any heading.');
    const button = screen.getByRole('button', { name: /Add a section/ });
    expect(button.closest('.doc-row')).not.toBeNull();
  });

  it('keeps the row that holds the focus mounted when it scrolls away', async () => {
    const { container, box } = open();
    const ref = sectionRef(0, 0);
    const index = sectionRowIndex(0, 0);
    const link = container.querySelector<HTMLElement>(`[data-ref="${ref}"] .wikilink`);
    expect(link).not.toBeNull();
    act(() => link!.focus());
    expect(getState().selectedRef).toBeNull();
    await act(async () => {
      box.scrollTop = spanStart(sectionRowIndex(9, 0));
    });
    await waitFor(() => expect(mountedRows(container).some((row) => row.index > sectionRowIndex(5, 0))).toBe(true));
    expect(document.activeElement).toBe(link);
    expect(container.querySelector(`[data-doc-row="${index}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-doc-row="${index + 1}"]`)).toBeNull();
  }, 30_000);
});

describe('revealing a section that is not drawn yet', () => {
  it('scrolls to any section the selection moves to by index, and puts it in view', async () => {
    const { container } = open();
    for (const [chapter, section] of [
      [3, 7],
      [0, 0],
      [6, 19],
      [11, 19],
      [5, 11],
    ]) {
      const ref = sectionRef(chapter, section);
      expect(container.querySelector(`[data-doc-row="${sectionRowIndex(chapter, section)}"]`), `${ref} is not drawn`).toBeNull();
      await reveal(ref, sectionRowIndex(chapter, section), container);
      for (let check = 0; check < 40 && getState().viewRef !== sectionAtReadingLine(container); check++) await settle(50);
      expect(getState().viewRef, ref).toBe(sectionAtReadingLine(container));
    }
  }, 30_000);

  it('follows a link into a section that was not drawn', async () => {
    const { container } = open();
    expect(container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`)).toBeNull();
    fireEvent.click(screen.getByText('the last section'));
    await still(() => container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`));
    expect(getState().selectedRef).toBe(sectionRef(11, 19));
    expect(container.querySelector(`[data-ref="${sectionRef(11, 19)}"]`)).not.toBeNull();
    const row = container.querySelector<HTMLElement>(`[data-doc-row="${sectionRowIndex(11, 19)}"]`);
    expect(row!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(row!.getBoundingClientRect().top).toBeLessThan(VIEW);
  }, 30_000);

  it('opens to the hit chosen in the quick switcher', async () => {
    const user = userEvent.setup();
    const { container } = open(
      generated(),
      <>
        <KeyboardPage />
        <QuickSwitcher />
      </>
    );
    expect(container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`)).toBeNull();
    act(() => setState({ switcherOpen: true }));
    await user.type(screen.getByPlaceholderText('Find a chapter, a section, or some text'), 'Section 11-19');
    await user.keyboard('{Enter}');
    const row = await still(() => container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`));
    expect(getState().selectedRef).toBe(sectionRef(11, 19));
    expect(row).not.toBeNull();
    expect(row!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(row!.getBoundingClientRect().top).toBeLessThan(VIEW);
  }, 30_000);

  it('opens to the row pressed in the Contents column', async () => {
    const user = userEvent.setup();
    const { container } = open(
      generated(),
      <>
        <DocumentView readOnly={false} />
        <Contents readOnly={false} />
      </>
    );
    expect(container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`)).toBeNull();
    await user.click(screen.getByText('Section 11-19'));
    const row = await still(() => container.querySelector(`[data-doc-row="${sectionRowIndex(11, 19)}"]`));
    expect(getState().selectedRef).toBe(sectionRef(11, 19));
    expect(row).not.toBeNull();
    expect(row!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(row!.getBoundingClientRect().top).toBeLessThan(VIEW);
  }, 30_000);

  it('opens to the section added with the keyboard, and starts editing it', async () => {
    const { container } = open(generated(), <KeyboardPage />);
    act(() => setState({ selectedRef: sectionRef(8, 0) }));
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const rowWaiting = () => {
      const ref = getState().editingRef;
      return ref ? (container.querySelector(`section[data-ref="${ref}"]`)?.closest<HTMLElement>('[data-doc-row]') ?? null) : null;
    };
    await still(rowWaiting);
    const created = getState().editingRef;
    expect(created).not.toBeNull();
    expect(created!.startsWith('08-window#')).toBe(true);
    const element = container.querySelector<HTMLElement>(`section[data-ref="${created}"]`);
    expect(element).not.toBeNull();
    expect(element!.querySelector('textarea[aria-label="Title"]')).not.toBeNull();
    const row = element!.closest<HTMLElement>('[data-doc-row]')!;
    expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(row.getBoundingClientRect().top).toBeLessThan(VIEW);
    act(() => getState().editSession?.actor.send({ type: 'CLOSE' }));
  }, 30_000);

  it('moves with j to a section that was not drawn, and lands on it', async () => {
    const { container } = open(generated(), <KeyboardPage />);
    act(() => setState({ selectedRef: getState().spec.sections[0].ref }));
    const target = getState().spec.sections[40].ref;
    expect(container.querySelector(`[data-doc-row="${sectionRowIndex(1, 18)}"]`), `${target} is not drawn`).toBeNull();
    for (let press = 0; press < 40; press++) {
      act(() => {
        fireEvent.keyDown(window, { key: 'j' });
      });
    }
    const landed = await still(() => container.querySelector(`section[data-ref="${target}"]`)?.closest<HTMLElement>('[data-doc-row]') ?? null);
    expect(getState().selectedRef).toBe(target);
    expect(landed, target).not.toBeNull();
    expect(landed!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(landed!.getBoundingClientRect().top).toBeLessThan(VIEW);
  }, 30_000);
});

describe('the page keeps its behaviour while it draws only the rows near the viewport', () => {
  it('reads without controls, and a double click starts no editor', () => {
    const { container, box } = open(
      generated(),
      <KeyboardPage readOnly />
    );
    act(() => {
      box.scrollTop = 8000;
    });
    const sections = [...container.querySelectorAll<HTMLElement>('.doc-row section[data-ref]')];
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) expect(section.querySelector('.sec-actions')).toBeNull();
    fireEvent.doubleClick(sections[sections.length - 1].querySelector('.sec-title')!);
    expect(getState().editSession).toBeNull();
  });

  it('dims the sections outside the compiled context after scrolling to them', async () => {
    const { container } = open();
    act(() => setState({ selectedRef: sectionRef(0, 0), contextHighlight: true }));
    act(() => {
      const box = container.querySelector<HTMLElement>('.doc-scroll')!;
      box.scrollTop = 16000;
    });
    const dimmed = [...container.querySelectorAll<HTMLElement>('.doc-row .sec.is-dim')];
    expect(dimmed.length).toBeGreaterThan(0);
    const selected = sectionRef(0, 0);
    expect(dimmed.every((section) => section.dataset.ref !== selected)).toBe(true);
  });

  it('marks the selected section and its lineage where it lands', async () => {
    const { container } = open();
    await reveal(sectionRef(7, 4), sectionRowIndex(7, 4), container);
    const selected = container.querySelector<HTMLElement>(`.doc-row section[data-ref="${sectionRef(7, 4)}"]`);
    expect(selected).toHaveClass('is-selected');
    expect(selected).toHaveAttribute('aria-current', 'true');
    const lineage = [...container.querySelectorAll<HTMLElement>('.doc-row section.is-lineage')];
    expect(lineage.length).toBeGreaterThan(0);
    expect(lineage.every((section) => Number(section.closest<HTMLElement>('[data-doc-row]')!.dataset.docRow) < sectionRowIndex(7, 4))).toBe(true);
  });

  it('undoes and redoes an edit, and comes back to the section that was selected', async () => {
    const { container } = open();
    const ref = sectionRef(9, 6);
    act(() => setState({ selectedRef: ref }));
    await act(async () => {
      await setStatus(ref, 'done');
    });
    expect(container.querySelector(`[data-ref="${ref}"] .status-word`)?.textContent).toBe('done');
    act(() => {
      container.querySelector<HTMLElement>('.doc-scroll')!.scrollTop = 0;
    });
    await act(async () => {
      expect(await undo()).toBe(true);
    });
    await still(() => container.querySelector(`section[data-ref="${ref}"]`)?.closest<HTMLElement>('[data-doc-row]') ?? null);
    expect(getState().selectedRef).toBe(ref);
    expect(container.querySelector(`[data-ref="${ref}"] .status-word`)).toBeNull();
    expect(container.querySelector(`section[data-ref="${ref}"]`)).not.toBeNull();
    await act(async () => {
      expect(await redo()).toBe(true);
    });
    await still(() => container.querySelector(`[data-ref="${ref}"] .status-word`));
    expect(container.querySelector(`[data-ref="${ref}"] .status-word`)?.textContent).toBe('done');
  }, 30_000);

  it('follows a backlink to a section that was not drawn', async () => {
    const files = [
      file('00-to.md', ['# To', '', '## Target', '', 'The place everything points at.'].join('\n')),
      ...Array.from({ length: 8 }, (_, index) =>
        file(`${String(index + 1).padStart(2, '0')}-filler.md`, [`# Filler ${index}`, '', `## Part ${index}`, '', 'Filler words.'].join('\n'))
      ),
      file('09-from.md', ['# From', '', '## Source', '', 'It mentions [[00-to#target|the target]].'].join('\n')),
    ];
    const { container } = open(files, <LinksPage target="00-to#target" />);
    expect(getState().backlinks.get('00-to#target')).toEqual(['09-from#source']);
    expect(container.querySelector('section[data-ref="09-from#source"]')).toBeNull();
    await userEvent.setup().click(screen.getByTitle('09-from#source'));
    const row = await still(() => container.querySelector('section[data-ref="09-from#source"]')?.closest<HTMLElement>('[data-doc-row]') ?? null);
    expect(getState().selectedRef).toBe('09-from#source');
    expect(row).not.toBeNull();
    expect(row!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(row!.getBoundingClientRect().top).toBeLessThan(VIEW);
  }, 30_000);
});

describe('the document holds its window and its place under review', () => {
  it('never pins a row index past the rows when the document shrinks under the focus', () => {
    const { container } = open();
    act(() => select(sectionRef(0, 4)));
    const button = container.querySelector<HTMLButtonElement>('[data-doc-row="6"] button[aria-label="Edit this section"]');
    expect(button).not.toBeNull();
    act(() => button!.focus());
    expect(document.activeElement).toBe(button);
    act(() => setFiles([file('01-tiny.md', '# Tiny')]));
    expect(container.querySelectorAll('[data-doc-row]')).toHaveLength(2);
  });

  it('stops correcting once the page is clamped, without writing the scroll again', async () => {
    const { box } = open();
    act(() => select(sectionRef(11, 19), { scroll: true }));
    await settle(120);
    const writes = writesOf(box);
    await settle(1200);
    expect(writesOf(box) - writes).toBeLessThan(5);
  }, 30_000);

  it('yields to a wheel, a pointer press or a touch during a reveal', async () => {
    const { box } = open();
    for (const stop of [() => fireEvent.wheel(box), () => fireEvent.pointerDown(box), () => fireEvent.touchStart(box)]) {
      act(() => select(sectionRef(11, 19), { scroll: true }));
      await settle(16);
      act(() => {
        stop();
        box.scrollTop = 600;
      });
      await settle(400);
      expect(box.scrollTop).toBeLessThan(1000);
      act(() => {
        box.scrollTop = 0;
      });
    }
  }, 30_000);

  it('yields to a scrolling key during a reveal', async () => {
    const { box } = open();
    act(() => select(sectionRef(11, 19), { scroll: true }));
    await settle(16);
    act(() => {
      fireEvent.keyDown(window, { key: 'PageDown' });
      box.scrollTop = 600;
    });
    await settle(400);
    expect(box.scrollTop).toBeLessThan(1000);
  }, 30_000);

  it('stays windowed when the page is laid out but the scroller is briefly empty', async () => {
    geometry?.restore();
    geometry = installGeometry({ page: 800, height: 0 });
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    setFiles(generated());
    const view = render(<DocumentView readOnly={false} />);
    const box = scrollable(view.container.querySelector<HTMLElement>('.doc-scroll')!);
    expect(view.container.querySelector('.doc-list')).toHaveClass('is-windowed');
    expect(view.container.querySelectorAll('[data-doc-row]').length).toBeLessThan(50);
    geometry.size(VIEW);
    geometry.resize(box);
    await settle(120);
    expect(view.container.querySelectorAll('[data-doc-row]').length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('[data-doc-row]').length).toBeLessThan(50);
  }, 30_000);

  it('never draws every row again after the scroller empties', async () => {
    const { container, box } = open();
    geometry!.size(0);
    geometry!.resize(box);
    await settle(80);
    expect(container.querySelector('.doc-list')).toHaveClass('is-windowed');
    expect(container.querySelectorAll('[data-doc-row]').length).toBeLessThan(50);
  });

  it('keeps the measured row gaps when the column width changes under the rows', async () => {
    const { container, box } = open();
    const list = () => container.querySelector<HTMLElement>('.doc-list')!;
    const gaps = () => {
      const rows = [...container.querySelectorAll<HTMLElement>('.doc-row')].sort(
        (a, b) => Number(a.dataset.docRow) - Number(b.dataset.docRow)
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

describe('the document under review, again', () => {
  it('keeps revealing while a key is typed in, modified or claimed by a control', async () => {
    const { container, box } = open();
    const cases: Array<() => void> = [
      () => {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
        fireEvent.keyDown(input, { key: ' ' });
        input.remove();
      },
      () => fireEvent.keyDown(window, { key: 'ArrowDown', metaKey: true }),
      () => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        document.body.appendChild(menu);
        fireEvent.keyDown(menu, { key: ' ' });
        menu.remove();
      },
      () => {
        const event = new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true });
        event.preventDefault();
        window.dispatchEvent(event);
      },
      () => {
        const button = document.createElement('button');
        button.addEventListener('keydown', (event) => event.preventDefault());
        document.body.appendChild(button);
        button.focus();
        fireEvent.keyDown(button, { key: ' ' });
        button.remove();
      },
      () => {
        const host = document.createElement('div');
        host.setAttribute('contenteditable', 'true');
        const child = document.createElement('span');
        child.textContent = 'editing';
        host.appendChild(child);
        document.body.appendChild(host);
        child.focus();
        fireEvent.keyDown(child, { key: ' ' });
        host.remove();
      },
    ];
    for (const [index, fire] of cases.entries()) {
      act(() => {
        box.scrollTop = 0;
      });
      act(() => select(sectionRef(6, 19), { scroll: true }));
      act(fire);
      const row = await still(() => container.querySelector<HTMLElement>(`[data-doc-row="${sectionRowIndex(6, 19)}"]`));
      expect(row, `case ${index}`).not.toBeNull();
      const top = row!.getBoundingClientRect().top;
      expect(top, `case ${index}`).toBeGreaterThanOrEqual(0);
      expect(top, `case ${index}`).toBeLessThan(VIEW);
    }
  }, 30_000);
});
