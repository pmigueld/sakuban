import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { isPanStart } from '../../features/columns/useCanvasGestures';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-engine.md', ['# Engine <!-- section:id="engine" status="ready" -->', 'Intro.', '## Runs', 'A run.', '### Lifecycle', 'Steps.', '## Agents', 'CLIs.'].join('\n\n')),
  file('02-interface.md', ['# Interface', 'Beside the text.', '## Margin', 'Tabs.'].join('\n\n')),
];

// jsdom has no pointer capture; the hook asks for it once a pan begins.
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};

/** Scroll position a test can read and write, since jsdom keeps none. */
function scrollable(el: HTMLElement, left = 0, top = 0): void {
  let x = left;
  let y = top;
  Object.defineProperty(el, 'scrollLeft', { configurable: true, get: () => x, set: (value: number) => (x = value) });
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => y, set: (value: number) => (y = value) });
}

/** The buttons held since the last pointerdown, as a browser reports them on every pointer event. */
let held = 0;
const BUTTON_MASK = [1, 4, 2];

/** The gesture the page is in, as the statechart writes it on the root element. */
const gesture = () => document.documentElement.getAttribute('data-gesture');

/** A pointer event with the fields jsdom leaves out of PointerEvent. Returns the event, as dispatched. */
function pointer(target: Element, type: string, at: { x?: number; y?: number; button?: number; pointerType?: string; buttons?: number } = {}): Event {
  if (type === 'pointerdown') held = BUTTON_MASK[at.button ?? 0];
  if (type === 'pointerup' || type === 'pointercancel') held = 0;
  const buttons = at.buttons ?? held;
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x ?? 0, clientY: at.y ?? 0, button: at.button ?? 0, buttons });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: at.pointerType ?? 'mouse' },
  });
  target.dispatchEvent(event);
  return event;
}

function element(html: string): Element {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild as Element;
}

describe('isPanStart', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('starts on the primary button over the desk and the empty space of a column', () => {
    const canvas = element('<div class="gcanvas"><div class="gcol"></div></div>');
    expect(isPanStart(canvas, 0, 'mouse')).toBe(true);
    expect(isPanStart(canvas.querySelector('.gcol')!, 0, 'mouse')).toBe(true);
  });

  it('does not start on the primary button over a card, a control in it, the add-first button or the trail', () => {
    const canvas = element(
      '<div class="gcanvas"><div class="gcol"><article class="gcard"><p>Words</p><button>Edit</button></article><button class="gadd-first">Add</button></div></div>'
    );
    expect(isPanStart(canvas.querySelector('.gcard p')!, 0, 'mouse')).toBe(false);
    expect(isPanStart(canvas.querySelector('.gcard button')!, 0, 'mouse')).toBe(false);
    expect(isPanStart(canvas.querySelector('.gadd-first')!, 0, 'mouse')).toBe(false);
    const trail = element('<nav class="gtrail"><button class="gtrail-item">Chapter</button></nav>');
    expect(isPanStart(trail.querySelector('.gtrail-item')!, 0, 'mouse')).toBe(false);
  });

  it('starts on the middle button over a card', () => {
    const canvas = element('<div class="gcanvas"><div class="gcol"><article class="gcard"><p>Words</p></article></div></div>');
    expect(isPanStart(canvas.querySelector('.gcard p')!, 1, 'mouse')).toBe(true);
  });

  it('never starts on touch, nor on the right button', () => {
    const canvas = element('<div class="gcanvas"><div class="gcol"><article class="gcard"><p>Words</p></article></div></div>');
    expect(isPanStart(canvas, 0, 'touch')).toBe(false);
    expect(isPanStart(canvas.querySelector('.gcard p')!, 1, 'touch')).toBe(false);
    expect(isPanStart(canvas, 2, 'mouse')).toBe(false);
  });
});

describe('the canvas gestures in ColumnsView', () => {
  beforeEach(() => {
    resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
    setFiles(FILES);
    setState({ selectedRef: '01-engine#runs' });
  });
  afterEach(cleanup);

  function mount() {
    const { container } = render(<ColumnsView readOnly={false} />);
    const canvas = container.querySelector<HTMLElement>('.gcanvas')!;
    const column = container.querySelector<HTMLElement>('.gcol[data-depth="1"]')!;
    scrollable(canvas, 300, 0);
    scrollable(column, 0, 200);
    const card = (ref: string) => container.querySelector(`[data-ref="${ref}"]`)!;
    return { canvas, column, card };
  }

  it('moves nothing for a press that travels less than three pixels', () => {
    const { canvas, column } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    pointer(canvas, 'pointermove', { x: 102, y: 100 });
    expect(canvas.scrollLeft).toBe(300);
    expect(column.scrollTop).toBe(200);
    expect(gesture()).not.toBe('panning');
    pointer(canvas, 'pointerup', { x: 102, y: 100 });
  });

  it('pans the canvas and the column under the press by the pointer’s travel, and ends on release', () => {
    const { canvas, column, card } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    pointer(canvas, 'pointermove', { x: 140, y: 130 });
    expect(canvas.scrollLeft).toBe(260);
    expect(column.scrollTop).toBe(170);
    expect(gesture()).toBe('panning');

    pointer(canvas, 'pointerup', { x: 140, y: 130 });
    expect(gesture()).not.toBe('panning');

    // The click the browser fires at release does not select the card under the pointer.
    card('01-engine#agents').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(getState().selectedRef).toBe('01-engine#runs');
  });

  // Before the press becomes a pan nothing is captured, so a release outside the canvas never arrives.
  it('does not pan on a later hover when the press was released outside the canvas', () => {
    const { canvas, column } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    held = 0;
    pointer(canvas, 'pointermove', { x: 160, y: 140 });
    expect(canvas.scrollLeft).toBe(300);
    expect(column.scrollTop).toBe(200);
    expect(gesture()).not.toBe('panning');
  });

  it('leaves everything as it was for a press and release on the desk without movement', () => {
    const { canvas, column } = mount();
    pointer(column, 'pointerdown', { x: 10, y: 10 });
    pointer(canvas, 'pointerup', { x: 10, y: 10 });
    expect(canvas.scrollLeft).toBe(300);
    expect(column.scrollTop).toBe(200);
    expect(gesture()).not.toBe('panning');
  });

  // A middle-button release fires `auxclick`, not `click`, as Chrome does.
  it('pans from a card with the middle button, swallows its auxclick, and prevents the default press', () => {
    const { canvas, card } = mount();
    const press = pointer(card('01-engine#agents'), 'pointerdown', { x: 50, y: 50, button: 1 });
    expect(press.defaultPrevented).toBe(true);
    pointer(canvas, 'pointermove', { x: 80, y: 50 });
    expect(canvas.scrollLeft).toBe(270);
    pointer(canvas, 'pointerup', { x: 80, y: 50, button: 1 });
    const auxclick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    card('01-engine#agents').dispatchEvent(auxclick);
    expect(auxclick.defaultPrevented).toBe(true);
    expect(getState().selectedRef).toBe('01-engine#runs');
  });

  // Found in review: after a middle-button pan the next click anywhere, the header's buttons
  // included, was swallowed, because the click the swallow waited for never comes.
  it('leaves the next click alone after a middle-button pan', () => {
    const { canvas, card } = mount();
    pointer(card('01-engine#agents'), 'pointerdown', { x: 50, y: 50, button: 1 });
    pointer(canvas, 'pointermove', { x: 80, y: 50 });
    pointer(canvas, 'pointerup', { x: 80, y: 50, button: 1 });
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    const clicked = vi.fn();
    outside.addEventListener('click', clicked);
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(clicked).toHaveBeenCalledTimes(1);
    outside.remove();
  });

  it('stops swallowing once the release has had its click, even if none came', async () => {
    const { canvas, column, card } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    pointer(canvas, 'pointermove', { x: 140, y: 130 });
    pointer(canvas, 'pointerup', { x: 140, y: 130 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    card('01-engine#agents').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(getState().selectedRef).toBe('01-engine#agents');
  });

  it('does not pan from a card with the primary button', () => {
    const { canvas, column, card } = mount();
    pointer(card('01-engine#agents'), 'pointerdown', { x: 50, y: 50 });
    pointer(canvas, 'pointermove', { x: 90, y: 80 });
    expect(canvas.scrollLeft).toBe(300);
    expect(column.scrollTop).toBe(200);
    expect(gesture()).not.toBe('panning');
    pointer(canvas, 'pointerup', { x: 90, y: 80 });
  });

  /** Whether a selection starting on `target` is stopped: the event's default is prevented. */
  function selectionStopped(target: Element): boolean {
    const event = new Event('selectstart', { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('stops selection on the whole page while a pan is pending or active, and lets it go on release', () => {
    const { canvas, column, card } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    expect(gesture()).toBe('pressed');
    expect(selectionStopped(card('01-engine#agents'))).toBe(true);
    expect(selectionStopped(document.body)).toBe(true);

    pointer(canvas, 'pointermove', { x: 140, y: 130 });
    expect(gesture()).toBe('panning');
    expect(selectionStopped(card('01-engine#agents'))).toBe(true);
    expect(selectionStopped(document.body)).toBe(true);

    pointer(canvas, 'pointerup', { x: 140, y: 130 });
    expect(gesture()).toBeNull();
    expect(selectionStopped(card('01-engine#agents'))).toBe(false);
    expect(selectionStopped(document.body)).toBe(false);
  });

  it('does not stop selection for a press on a card’s body, which is not a gesture', () => {
    const { card } = mount();
    const body = card('01-engine#agents').querySelector<HTMLElement>('p') ?? card('01-engine#agents');
    pointer(body, 'pointerdown', { x: 50, y: 50 });
    expect(gesture()).toBeNull();
    expect(selectionStopped(body)).toBe(false);
    pointer(body, 'pointerup', { x: 50, y: 50 });
  });

  it('clears the selection when a pan becomes active, not on the press', () => {
    const { canvas, column } = mount();
    const removeAllRanges = vi.fn();
    const spy = vi.spyOn(window, 'getSelection').mockReturnValue({ removeAllRanges, toString: () => '' } as unknown as Selection);
    try {
      pointer(column, 'pointerdown', { x: 100, y: 100 });
      expect(removeAllRanges).not.toHaveBeenCalled();
      pointer(canvas, 'pointermove', { x: 140, y: 130 });
      expect(removeAllRanges).toHaveBeenCalledTimes(1);
      pointer(canvas, 'pointerup', { x: 140, y: 130 });
    } finally {
      spy.mockRestore();
    }
  });

  it('gives back the selection when the canvas goes away in the middle of a pan', () => {
    const { canvas, column } = mount();
    pointer(column, 'pointerdown', { x: 100, y: 100 });
    pointer(canvas, 'pointermove', { x: 140, y: 130 });
    expect(gesture()).toBe('panning');
    cleanup();
    expect(gesture()).toBeNull();
    expect(selectionStopped(document.body)).toBe(false);
  });
});
