import { RefObject, useEffect } from 'react';
import { isInteractive } from '../document/SectionBlock';

/** How far the pointer must travel before a press becomes a pan. Less than this stays an ordinary click. */
const THRESHOLD = 3;

/**
 * Whether a press on `target` starts a pan. Touch never does: it already scrolls natively. The
 * primary button pans the empty desk, never a card, a control, the add-first button or the trail.
 * The middle button pans from anywhere, cards included.
 */
export function isPanStart(target: Element, button: number, pointerType: string): boolean {
  if (pointerType === 'touch') return false;
  if (button === 1) return true;
  if (button !== 0) return false;
  if (target.closest('.gcard, .gadd-first, .gtrail')) return false;
  return !isInteractive(target);
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  startLeft: number;
  /** The column the press went down in, if any; its own scroll moves with the pointer. */
  column: HTMLElement | null;
  startTop: number;
  moved: boolean;
}

/**
 * Drag the desk to move around the canvas. The canvas scrolls sideways and the column under the
 * press scrolls up and down, both by the pointer's travel. A press that does not travel stays a
 * click; after a pan that moved, the one click the browser fires at its end is swallowed.
 */
export function usePan(canvas: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = canvas.current;
    if (!root) return;

    let drag: Drag | null = null;
    let swallow: ((event: MouseEvent) => void) | null = null;

    const dropSwallow = () => {
      if (!swallow) return;
      window.removeEventListener('click', swallow, true);
      swallow = null;
    };

    const onPointerDown = (event: PointerEvent) => {
      dropSwallow();
      const target = event.target;
      if (!(target instanceof Element) || !root.contains(target)) return;
      if (!isPanStart(target, event.button, event.pointerType)) return;
      // Stops the browser's middle-click autoscroll from starting.
      if (event.button === 1) event.preventDefault();
      const column = target.closest<HTMLElement>('.gcol');
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: root.scrollLeft,
        column,
        startTop: column?.scrollTop ?? 0,
        moved: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      const current = drag;
      if (!current || event.pointerId !== current.pointerId) return;
      // Released outside the canvas before the press became a pan: nothing was captured, so the
      // release never came here. A pointer that moves with no button held is not panning.
      if (event.buttons === 0) {
        drag = null;
        return;
      }
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (!current.moved) {
        if (Math.hypot(dx, dy) < THRESHOLD) return;
        current.moved = true;
        // Capture only once the press has become a pan: capturing at pointerdown would redirect the click.
        root.setPointerCapture(event.pointerId);
        root.setAttribute('data-panning', '');
      }
      root.scrollLeft = current.startLeft - dx;
      if (current.column) current.column.scrollTop = current.startTop - dy;
    };

    const onPointerEnd = (event: PointerEvent) => {
      const current = drag;
      if (!current || event.pointerId !== current.pointerId) return;
      drag = null;
      root.removeAttribute('data-panning');
      if (!current.moved) return;
      const swallowClick = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
        dropSwallow();
      };
      swallow = swallowClick;
      window.addEventListener('click', swallowClick, true);
    };

    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerup', onPointerEnd);
    root.addEventListener('pointercancel', onPointerEnd);
    root.addEventListener('lostpointercapture', onPointerEnd);
    return () => {
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerEnd);
      root.removeEventListener('pointercancel', onPointerEnd);
      root.removeEventListener('lostpointercapture', onPointerEnd);
      dropSwallow();
    };
  }, [canvas]);
}
