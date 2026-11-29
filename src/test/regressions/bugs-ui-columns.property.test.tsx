import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { mocked, stubGlobal, unstubAllGlobals } from '../mocks';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { hashText, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { placementAt, previewDrop } from '../../lib/drop';
import { dropSection } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

vi.mock('../../store/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../store/actions')>();
  return { ...original, dropSection: vi.fn(async () => true) };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [file('01-one.md', ['# Alpha', '', '## Beta', '', 'B.', '', '## Gamma', '', 'G.', ''].join('\n'))];

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
const BOXES: Record<string, Box> = {
  '01-one#alpha': { left: 0, top: 0, width: 300, height: 100 },
  '01-one#beta': { left: 300, top: 0, width: 300, height: 100 },
  '01-one#gamma': { left: 300, top: 100, width: 300, height: 100 },
};
const rect = (box: Box) =>
  ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => ({}) }) as DOMRect;

const TOP_OF = (ref: string) => document.querySelector<HTMLElement>(`[data-ref="${ref}"]`)!;
const HEAD = (ref: string) => TOP_OF(ref).querySelector<HTMLElement>('.gcard-head')!;

let held = 0;
const press = (target: Element, x: number, y: number) => {
  held = 1;
  fireEvent.pointerDown(target, { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
};
const move = (x: number, y: number) => fireEvent.pointerMove(window, { clientX: x, clientY: y, buttons: held, pointerId: 1, pointerType: 'mouse' });
const release = (x: number, y: number) => {
  held = 0;
  fireEvent.pointerUp(window, { clientX: x, clientY: y, buttons: 0, pointerId: 1, pointerType: 'mouse' });
};

let under: string | null = null;
let frames: FrameRequestCallback[] = [];

function flushFrames(): void {
  const due = frames;
  frames = [];
  for (const callback of due) callback(0);
}

function layOut(root: ParentNode = document): void {
  for (const card of root.querySelectorAll<HTMLElement>('.gcard[data-ref]')) {
    const box = BOXES[card.dataset.ref!];
    if (box) card.getBoundingClientRect = () => rect(box);
  }
}

function scrollable(element: HTMLElement, left: number, top: number): void {
  let x = left;
  let y = top;
  Object.defineProperty(element, 'scrollLeft', { configurable: true, get: () => x, set: (value: number) => (x = value) });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => y, set: (value: number) => (y = value) });
}

function mount() {
  const { container } = render(<ColumnsView readOnly={false} />);
  layOut();
  const canvas = container.querySelector<HTMLElement>('.gcanvas')!;
  const columns = [...container.querySelectorAll<HTMLElement>('.gcol')];
  canvas.getBoundingClientRect = () => rect({ left: 0, top: 0, width: 600, height: 400 });
  columns.forEach((column, depth) => {
    column.getBoundingClientRect = () => rect({ left: depth * 300, top: 0, width: 300, height: 400 });
    scrollable(column, 0, 100);
  });
  scrollable(canvas, 200, 0);
  return { container, canvas, columns };
}

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles(FILES);
  mocked(dropSection).mockClear();
  under = null;
  frames = [];
  stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  stubGlobal('cancelAnimationFrame', () => {});
  document.elementFromPoint = () => (under ? HEAD(under) : null);
  Element.prototype.setPointerCapture = () => {};
});

afterEach(async () => {
  cleanup();
  unstubAllGlobals();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe('auto-scroll the column under the trail, and hide the add buttons while dragging (9622ee4)', () => {
  it('scrolls the column the pointer is across, wherever the pointer is along the top edge', () => {
    fc.assert(
      fc.property(fc.integer({ min: 310, max: 530 }), fc.integer({ min: 1, max: 71 }), (x, y) => {
        const { canvas, columns } = mount();
        under = null;
        press(HEAD('01-one#alpha'), 100, 20);
        move(x, y);
        flushFrames();
        const step = Math.min(18, Math.ceil(((72 - y) / 72) * 18));
        expect(columns[1].scrollTop).toBe(100 - step);
        expect(columns[0].scrollTop).toBe(100);
        expect(canvas.scrollLeft).toBe(200);
        release(x, y);
        cleanup();
      }),
      { numRuns: 10 }
    );
  });
});

describe('drop where the pointer is let go, and end a pan when the window goes (1881a59)', () => {
  it('drops on the card under the pointer at the release, not the one the last move aimed at', () => {
    const targets = ['01-one#alpha', '01-one#gamma'] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...targets),
        fc.constantFrom(...targets),
        fc.integer({ min: 10, max: 200 }),
        fc.integer({ min: 10, max: 90 }),
        (last, atRelease, x, y) => {
          const { container } = mount();
          mocked(dropSection).mockClear();
          const point = { x: BOXES[atRelease].left + x, y: BOXES[atRelease].top + y };
          const expected = previewDrop(getState().spec, '01-one#beta', atRelease, placementAt(BOXES[atRelease], point.x, point.y));
          under = last;
          press(HEAD('01-one#beta'), 350, 20);
          move(350, 60);
          under = atRelease;
          release(point.x, point.y);
          expect(dropSection).toHaveBeenCalledTimes(expected.ok ? 1 : 0);
          if (expected.ok) {
            expect(mocked(dropSection).mock.calls[0].slice(0, 2)).toEqual(['01-one#beta', atRelease]);
            expect(mocked(dropSection).mock.calls[0][2]).toBe(placementAt(BOXES[atRelease], point.x, point.y));
          }
          expect(container.querySelectorAll('[data-drop]')).toHaveLength(0);
          cleanup();
        }
      ),
      { numRuns: 12 }
    );
  });

  it('marks what is under a still pointer after a column scrolls beneath it', () => {
    const targets = ['01-one#alpha', '01-one#gamma'] as const;
    fc.assert(
      fc.property(fc.constantFrom(...targets), fc.constantFrom(...targets), (last, after) => {
        mount();
        under = last;
        press(HEAD('01-one#beta'), 350, 20);
        move(350, 60);
        expect(TOP_OF(last).getAttribute('data-drop')).not.toBeNull();
        under = after;
        fireEvent.scroll(document.querySelector('.gcol')!);
        const marked = [...document.querySelectorAll<HTMLElement>('[data-drop]')].map((card) => card.dataset.ref);
        expect(marked).toEqual([after]);
        release(350, 60);
        cleanup();
      }),
      { numRuns: 12 }
    );
  });
});

describe('a drag released off the page, or that loses the pointer, drops nothing (9177e12)', () => {
  it('never drops when the pointer capture goes while the card is aimed', () => {
    fc.assert(
      fc.property(fc.constantFrom('01-one#alpha', '01-one#gamma'), fc.integer({ min: 10, max: 200 }), (target, x) => {
        mount();
        mocked(dropSection).mockClear();
        under = target;
        press(HEAD('01-one#beta'), 350, 20);
        move(350, 60);
        const lost = Object.assign(new Event('lostpointercapture'), { pointerId: 1 });
        fireEvent(window, lost);
        expect(dropSection).not.toHaveBeenCalled();
        expect(document.documentElement.getAttribute('data-gesture')).toBeNull();
        expect(document.querySelectorAll('[data-drop], [data-dragging]')).toHaveLength(0);
        release(350 + x, 60);
        cleanup();
      }),
      { numRuns: 10 }
    );
  });
});
