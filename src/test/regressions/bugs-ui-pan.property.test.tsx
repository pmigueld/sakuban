import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { unstubAllGlobals } from '../mocks';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { hashText, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { isPanStart } from '../../features/columns/useCanvasGestures';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-engine.md', ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run.', '### Lifecycle', 'Steps.', '## Agents', 'CLIs.'].join('\n\n')),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.'].join('\n\n')),
];

function scrollable(element: HTMLElement, left: number, top: number): void {
  let x = left;
  let y = top;
  Object.defineProperty(element, 'scrollLeft', { configurable: true, get: () => x, set: (value: number) => (x = value) });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => y, set: (value: number) => (y = value) });
}

let held = 0;
const BUTTON_MASK = [1, 4, 2];
function pointer(target: Element, type: string, at: { x?: number; y?: number; button?: number; pointerType?: string } = {}): Event {
  if (type === 'pointerdown') held = BUTTON_MASK[at.button ?? 0];
  if (type === 'pointerup' || type === 'pointercancel') held = 0;
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x ?? 0, clientY: at.y ?? 0, button: at.button ?? 0, buttons: held });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: at.pointerType ?? 'mouse' } });
  target.dispatchEvent(event);
  return event;
}

const gesture = () => document.documentElement.getAttribute('data-gesture');

let places: HTMLElement;

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles(FILES);
  setState({ selectedRef: '01-engine#runs' });
  Element.prototype.setPointerCapture = () => {};
  const host = document.createElement('div');
  host.innerHTML = [
    '<div class="gcanvas"><div class="gcol">',
    '<article class="gcard"><p data-place="card-text">Words</p><button type="button" data-place="card-control">Edit</button></article>',
    '<button type="button" class="gadd-first" data-place="add-first">Add</button>',
    '<button type="button" class="gslot" data-place="slot">Slot</button>',
    '<button type="button" data-place="desk-control">Control</button>',
    '<div data-place="desk"></div>',
    '<div data-place="column"></div>',
    '</div></div>',
    '<nav class="gtrail"><button type="button" data-place="trail-item">Chapter</button></nav>',
  ].join('');
  document.body.append(host);
  places = host;
});

afterEach(() => {
  cleanup();
  places.remove();
  unstubAllGlobals();
});

function mount() {
  const { container } = render(<ColumnsView readOnly={false} />);
  const canvas = container.querySelector<HTMLElement>('.gcanvas')!;
  const column = container.querySelector<HTMLElement>('.gcol[data-depth="1"]')!;
  const card = (ref: string) => container.querySelector(`[data-ref="${ref}"]`)!;
  scrollable(canvas, 300, 0);
  scrollable(column, 0, 200);
  return { canvas, column, card };
}

describe('no column scrolls sideways, and the desk pans with the mouse (9a46bce)', () => {
  it('pans from the desk with the primary button, from anywhere with the middle one, and never on touch', () => {
    const place = fc.constantFrom('desk', 'column', 'card-text', 'card-control', 'add-first', 'slot', 'desk-control', 'trail-item');
    fc.assert(
      fc.property(place, fc.constantFrom(0, 1, 2), fc.constantFrom('mouse', 'touch', 'pen'), (where, button, pointerType) => {
        const target = places.querySelector<HTMLElement>(`[data-place="${where}"]`)!;
        const blocked = where !== 'desk' && where !== 'column';
        const expected = pointerType !== 'touch' && (button === 1 || (button === 0 && !blocked));
        expect(isPanStart(target, button, pointerType)).toBe(expected);
      }),
      { numRuns: 30 }
    );
  });

  it('moves the canvas and the column by the pointer travel from three pixels on, and not below it', () => {
    fc.assert(
      fc.property(fc.integer({ min: -150, max: 150 }), fc.integer({ min: -150, max: 150 }), (dx, dy) => {
        const { canvas, column } = mount();
        pointer(column, 'pointerdown', { x: 100, y: 100 });
        pointer(canvas, 'pointermove', { x: 100 + dx, y: 100 + dy });
        if (Math.hypot(dx, dy) >= 3) {
          expect(canvas.scrollLeft).toBe(300 - dx);
          expect(column.scrollTop).toBe(200 - dy);
          expect(gesture()).toBe('panning');
        } else {
          expect(canvas.scrollLeft).toBe(300);
          expect(column.scrollTop).toBe(200);
          expect(gesture()).not.toBe('panning');
        }
        pointer(canvas, 'pointerup', { x: 100 + dx, y: 100 + dy });
        expect(gesture()).not.toBe('panning');
        cleanup();
      }),
      { numRuns: 15 }
    );
  });
});

describe('three findings from review of dragging, undo and panning (1a214ec)', () => {
  it('swallows the click the pan button itself fires, in the turn of its release', () => {
    fc.assert(
      fc.property(fc.constantFrom(0, 1), (button) => {
        const { canvas, column, card } = mount();
        const target = button === 1 ? card('01-engine#agents') : column;
        pointer(target, 'pointerdown', { x: 100, y: 100, button });
        pointer(canvas, 'pointermove', { x: 140, y: 130 });
        pointer(canvas, 'pointerup', { x: 140, y: 130, button });
        const following = new MouseEvent(button === 1 ? 'auxclick' : 'click', { bubbles: true, cancelable: true, button });
        target.dispatchEvent(following);
        expect(following.defaultPrevented).toBe(true);
        cleanup();
      }),
      { numRuns: 6 }
    );
  });

  it('stops swallowing once the release has had its turn, so a later click reaches its target', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(0, 1), async (button) => {
        const { canvas, column, card } = mount();
        const target = button === 1 ? card('01-engine#agents') : column;
        pointer(target, 'pointerdown', { x: 100, y: 100, button });
        pointer(canvas, 'pointermove', { x: 140, y: 130 });
        pointer(canvas, 'pointerup', { x: 140, y: 130, button });
        await new Promise((resolve) => setTimeout(resolve, 0));
        const outside = document.createElement('button');
        document.body.append(outside);
        const clicked = vi.fn();
        outside.addEventListener('click', clicked);
        outside.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(clicked).toHaveBeenCalledTimes(1);
        outside.remove();
        cleanup();
      }),
      { numRuns: 6 }
    );
  });
});
