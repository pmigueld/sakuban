import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { dropSection } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';

// The real actions, except the drop, which is only asked about here.
vi.mock('../../store/actions', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../store/actions')>();
  return { ...original, dropSection: vi.fn(async () => true) };
});

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('01-one.md', ['# Alpha', '', '## Beta', '', 'B.', '', '## Gamma', '', 'G.', ''].join('\n')),
  file('02-two.md', ['Opening text.', '', '# Other', '', 'Elsewhere.', ''].join('\n')),
];

/** jsdom does no layout: each card is given a box, and the pointer finds cards by these. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
const BOXES: Record<string, Box> = {
  '01-one#alpha': { left: 0, top: 0, width: 300, height: 100 },
  '02-two#other': { left: 0, top: 100, width: 300, height: 100 },
  '01-one#beta': { left: 300, top: 0, width: 300, height: 100 },
  '01-one#gamma': { left: 300, top: 100, width: 300, height: 100 },
};

const TOP_OF = (ref: string) => document.querySelector<HTMLElement>(`[data-ref="${ref}"]`)!;
const HEAD = (ref: string) => TOP_OF(ref).querySelector<HTMLElement>('.gcard-head')!;
const marks = (ref: string) => {
  const card = TOP_OF(ref);
  return { drop: card.getAttribute('data-drop'), parent: card.hasAttribute('data-drop-parent'), dragging: card.hasAttribute('data-dragging') };
};
const ghostText = () => document.querySelector('.gdrag-where')?.textContent ?? null;

/** The buttons held since the last press, as a browser reports them on every move: a drag moves with its button down. */
let held = 0;
const press = (target: Element, x: number, y: number, init: PointerEventInit = {}) => {
  held = (init.button ?? 0) === 1 ? 4 : 1;
  return fireEvent.pointerDown(target, { clientX: x, clientY: y, button: 0, buttons: held, pointerId: 1, pointerType: 'mouse', ...init });
};
const move = (x: number, y: number) => fireEvent.pointerMove(window, { clientX: x, clientY: y, buttons: held, pointerId: 1, pointerType: 'mouse' });
const release = (x: number, y: number) => {
  held = 0;
  return fireEvent.pointerUp(window, { clientX: x, clientY: y, buttons: 0, pointerId: 1, pointerType: 'mouse' });
};
/** The gesture the page is in, as the statechart writes it on the root element. */
const gesture = () => document.documentElement.getAttribute('data-gesture');
/** Whether a selection starting on `target` is stopped: the event's default is prevented. */
function selectionStopped(target: Element): boolean {
  const event = new Event('selectstart', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** The element under a point: the header of the card whose box holds it. */
function elementAt(x: number, y: number): Element | null {
  const hit = Object.entries(BOXES).find(([, b]) => x >= b.left && x < b.left + b.width && y >= b.top && y < b.top + b.height);
  return hit ? HEAD(hit[0]) : null;
}

function layOut() {
  for (const card of document.querySelectorAll<HTMLElement>('.gcard[data-ref]')) {
    const box = BOXES[card.dataset.ref!];
    if (!box) continue;
    card.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => ({}) }) as DOMRect;
  }
}

function renderColumns(readOnly = false) {
  render(<ColumnsView readOnly={readOnly} />);
  layOut();
}

beforeEach(() => {
  resetState({ phase: 'ready', layout: 'columns', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles(FILES);
  vi.mocked(dropSection).mockClear();
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  document.elementFromPoint = (x: number, y: number) => elementAt(x, y);
  Element.prototype.setPointerCapture = () => {};
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  // The click after a drag is swallowed only until the browser's own click has come and gone.
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe('starting a drag', () => {
  it('marks the card and shows its ghost once the pointer has moved 4px, without changing the selection', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(352, 20);
    expect(marks('01-one#beta').dragging).toBe(false);
    move(355, 20);
    expect(marks('01-one#beta').dragging).toBe(true);
    expect(document.querySelector('.gdrag-title')?.textContent).toBe('Beta');
    expect(getState().selectedRef).toBeNull();
    release(355, 20);
  });

  it('is an ordinary click under 4px: the release selects the card, and nothing is dropped', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(352, 21);
    release(352, 21);
    fireEvent.click(HEAD('01-one#beta'));
    expect(getState().selectedRef).toBe('01-one#beta');
    expect(document.querySelector('.gdrag-ghost')).toBeNull();
    expect(dropSection).not.toHaveBeenCalled();
  });
});

describe('where the card would land', () => {
  it('marks the bottom half of a card after it, and its parent, and says so in the ghost', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(350, 160);
    expect(marks('01-one#gamma')).toEqual({ drop: 'after', parent: false, dragging: false });
    expect(marks('01-one#alpha').parent).toBe(true);
    expect(marks('01-one#beta').dragging).toBe(true);
    expect(ghostText()).toBe('After “Gamma”');
    release(350, 160);
  });

  it('marks the top half in front, and the right-hand zone as a subsection of that card itself', () => {
    renderColumns();
    // Gamma goes in front of Beta; Beta is already directly in front of Gamma, which would be the same place.
    press(HEAD('01-one#gamma'), 350, 120);
    move(350, 125);
    move(350, 10);
    expect(marks('01-one#beta')).toEqual({ drop: 'before', parent: false, dragging: false });
    expect(ghostText()).toBe('In front of “Beta”');
    expect(marks('01-one#alpha').parent).toBe(true);

    move(560, 20);
    expect(marks('01-one#beta')).toEqual({ drop: 'child', parent: true, dragging: false });
    expect(marks('01-one#alpha').parent).toBe(false);
    expect(ghostText()).toBe('Into “Beta”');
    release(560, 20);
  });
});

describe('ending a drag', () => {
  // Found in review: a column scrolled under a still pointer, and the drop went where the last move had aimed.
  it('drops where the pointer is let go, even when the card under it changed since the last move', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(350, 160);
    // The column scrolls: at the same point, the card under the pointer is now the top half of another one.
    const gamma = BOXES['01-one#gamma'];
    document.elementFromPoint = () => HEAD('01-one#alpha');
    const alpha = document.querySelector<HTMLElement>('.gcard[data-ref="01-one#alpha"]')!;
    alpha.getBoundingClientRect = () => ({ left: gamma.left, top: 150, width: gamma.width, height: 100, right: gamma.left + gamma.width, bottom: 250, x: gamma.left, y: 150, toJSON: () => ({}) }) as DOMRect;
    release(350, 160);

    expect(dropSection).toHaveBeenCalledTimes(1);
    expect(dropSection).toHaveBeenCalledWith('01-one#beta', '01-one#alpha', 'before');
  });

  it('marks what is under a still pointer after a column scrolls beneath it', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(350, 160);
    expect(TOP_OF('01-one#gamma').dataset.drop).toBe('after');

    const gamma = BOXES['01-one#gamma'];
    document.elementFromPoint = () => HEAD('01-one#alpha');
    TOP_OF('01-one#alpha').getBoundingClientRect = () => ({ left: gamma.left, top: 150, width: gamma.width, height: 100, right: gamma.left + gamma.width, bottom: 250, x: gamma.left, y: 150, toJSON: () => ({}) }) as DOMRect;
    fireEvent.scroll(document.querySelector('.gcol')!);

    expect(TOP_OF('01-one#alpha').dataset.drop).toBe('before');
    expect(TOP_OF('01-one#gamma').dataset.drop).toBeUndefined();
    release(350, 160);
  });

  it('calls dropSection once with the section, the target and the placement, and clears every mark', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(350, 160);
    release(350, 160);

    expect(dropSection).toHaveBeenCalledTimes(1);
    expect(dropSection).toHaveBeenCalledWith('01-one#beta', '01-one#gamma', 'after');
    expect(document.querySelectorAll('[data-dragging], [data-drop], [data-drop-parent], .gdrag-ghost')).toHaveLength(0);
    expect(gesture()).toBeNull();

    // The click the browser fires after the drag does not select the card under the pointer.
    fireEvent.click(HEAD('01-one#gamma'));
    expect(getState().selectedRef).toBeNull();
  });

  it('refuses another chapter: the target says so, the ghost gives the sentence, and release drops nothing', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(100, 150);
    expect(marks('02-two#other')).toEqual({ drop: 'refused', parent: false, dragging: false });
    expect(ghostText()).toBe('Sections move within their own chapter.');
    release(100, 150);
    expect(dropSection).not.toHaveBeenCalled();
    expect(document.querySelector('.gdrag-ghost')).toBeNull();
  });

  it('cancels on Escape: no drop, and no mark is left behind', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    move(350, 160);
    expect(marks('01-one#gamma').drop).toBe('after');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelectorAll('[data-dragging], [data-drop], [data-drop-parent], .gdrag-ghost')).toHaveLength(0);

    release(350, 160);
    expect(dropSection).not.toHaveBeenCalled();
  });
});

describe('where a drag does not start', () => {
  it('not in read-only mode, where there is no grip either', () => {
    renderColumns(true);
    expect(document.querySelector('.gcard-grip')).toBeNull();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 40);
    expect(marks('01-one#beta').dragging).toBe(false);
  });

  it('not from a button in the header', () => {
    renderColumns();
    fireEvent.click(HEAD('01-one#beta'));
    const button = TOP_OF('01-one#beta').querySelector<HTMLElement>('.gcard-actions button')!;
    expect(button).not.toBeNull();
    press(button, 350, 20);
    move(350, 40);
    expect(marks('01-one#beta').dragging).toBe(false);
    release(350, 40);
  });

  it('not from the chapter’s opening text', () => {
    renderColumns();
    const preamble = document.querySelector<HTMLElement>('.gpreamble')!;
    expect(preamble).not.toBeNull();
    press(preamble, 10, 10);
    move(10, 30);
    expect(document.querySelector('[data-dragging]')).toBeNull();
    expect(dropSection).not.toHaveBeenCalled();
  });

  it('not from a touch', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20, { pointerType: 'touch' });
    move(350, 40);
    expect(marks('01-one#beta').dragging).toBe(false);
    release(350, 40);
    expect(dropSection).not.toHaveBeenCalled();
  });
});

describe('selection while a card is dragged', () => {
  it('stops a selection on any element of the page from the press until the drag is over', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    expect(gesture()).toBe('pressed');
    expect(selectionStopped(HEAD('01-one#gamma'))).toBe(true);
    expect(selectionStopped(document.body)).toBe(true);

    move(350, 25);
    move(350, 160);
    expect(gesture()).toBe('dragging');
    expect(selectionStopped(document.body)).toBe(true);
    release(350, 160);
    expect(gesture()).toBeNull();
    expect(selectionStopped(document.body)).toBe(false);
  });

  it('stops a selection during the first pixels of a drag, before it is a drag', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(352, 20);
    expect(gesture()).toBe('pressed');
    expect(selectionStopped(HEAD('01-one#beta'))).toBe(true);
    release(352, 20);
    expect(selectionStopped(HEAD('01-one#beta'))).toBe(false);
  });

  it('does not stop a selection for a press on a card’s body', () => {
    renderColumns();
    const body = TOP_OF('01-one#beta').querySelector<HTMLElement>('.prose') ?? TOP_OF('01-one#beta');
    press(body, 350, 60);
    move(350, 80);
    expect(gesture()).toBeNull();
    expect(selectionStopped(body)).toBe(false);
    release(350, 80);
  });

  it('clears the selection when the drag becomes active, not on the press', () => {
    renderColumns();
    const removeAllRanges = vi.fn();
    const spy = vi.spyOn(window, 'getSelection').mockReturnValue({ removeAllRanges, toString: () => '' } as unknown as Selection);
    try {
      press(HEAD('01-one#beta'), 350, 20);
      expect(removeAllRanges).not.toHaveBeenCalled();
      move(350, 25);
      expect(removeAllRanges).toHaveBeenCalledTimes(1);
      release(350, 25);
    } finally {
      spy.mockRestore();
    }
  });

  it('gives back the selection when the view goes away in the middle of a drag', () => {
    renderColumns();
    press(HEAD('01-one#beta'), 350, 20);
    move(350, 25);
    expect(gesture()).toBe('dragging');
    cleanup();
    expect(gesture()).toBeNull();
    expect(selectionStopped(document.body)).toBe(false);
    expect(dropSection).not.toHaveBeenCalled();
  });
});
