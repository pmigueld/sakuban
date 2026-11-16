import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { type Placement, getSection } from '../../core';
import { placementAt, previewDrop, type DropPreview } from '../../lib/drop';
import { dropSection } from '../../store/actions';
import { getState } from '../../store/store';
import { isInteractive } from '../document/SectionBlock';

/** Travel, in pixels, before a press becomes a drag. Less is an ordinary click. */
const THRESHOLD = 4;
/** Auto-scroll: sideways within this many pixels of the canvas edge, along a column within this many of its ends. */
const CANVAS_EDGE = 56;
const COLUMN_EDGE = 72;
const MAX_STEP = 18;
/** Where the ghost sits relative to the pointer, so it does not hide what is under it. */
const GHOST_OFFSET = 14;

export type DropMark = Placement | 'refused';

/** What the reader sees of a drag. Changes only when the target, the placement or the preview does. */
export interface DragView {
  ref: string;
  title: string;
  fromLevel: number;
  /** The card under the pointer that counts as a target, or null over no card. */
  over: string | null;
  placement: Placement | null;
  preview: DropPreview | null;
}

/** Everything a drag needs while it is under way, kept out of React state. */
interface Session {
  ref: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  dragging: boolean;
  /** Set by Escape, a lost focus or a cancelled pointer: the drag shows nothing and writes nothing. */
  cancelled: boolean;
  over: string | null;
  placement: Placement | null;
  preview: DropPreview | null;
  frame: number;
  detach: () => void;
}

/** How fast an edge scrolls at a distance from it: zero outside the zone, faster towards the edge. */
function edgeStep(distance: number, zone: number): number {
  if (distance >= zone) return 0;
  return Math.min(MAX_STEP, Math.ceil(((zone - distance) / zone) * MAX_STEP));
}

/** Swallows the one click the browser fires after a drag, so the card under the pointer is not selected. */
function swallowNextClick(): void {
  const stop = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
}

/**
 * Drag a card to move it, and see where it lands. A press on a card's header starts it once the
 * pointer has travelled THRESHOLD pixels; releasing over a valid place calls `dropSection`.
 * Mouse and pen only: touch scrolls.
 */
export function useCardDrag({ readOnly, canvas }: { readOnly: boolean; canvas: RefObject<HTMLDivElement | null> }) {
  const [view, setView] = useState<DragView | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);

  /** Moves the ghost to the pointer. It writes the transform itself; React never sees the position. */
  const place = useCallback(() => {
    const s = session.current;
    const element = ghost.current;
    if (s && element) element.style.transform = `translate(${s.x + GHOST_OFFSET}px, ${s.y + GHOST_OFFSET}px)`;
  }, []);

  /** Finds the card under the pointer and, if it changed, tells the view what the drop would be. */
  const refresh = useCallback(() => {
    const s = session.current;
    if (!s?.dragging || s.cancelled) return;
    const card = document.elementFromPoint(s.x, s.y)?.closest<HTMLElement>('.gcard[data-ref]') ?? null;
    const over = card?.dataset.ref ?? null;
    const placement = card && over ? placementAt(card.getBoundingClientRect(), s.x, s.y) : null;
    if (over === s.over && placement === s.placement) return;
    const preview = over && placement ? previewDrop(getState().spec, s.ref, over, placement) : null;
    s.over = over;
    s.placement = placement;
    s.preview = preview;
    setView((current) => (current ? { ...current, over, placement, preview } : current));
  }, []);

  /** Scrolls the canvas sideways near its edges and the column under the pointer near its ends. True if anything moved. */
  const scrollEdges = useCallback(
    (x: number, y: number): boolean => {
      let moved = false;
      const row = canvas.current;
      if (row) {
        const box = row.getBoundingClientRect();
        const step = edgeStep(box.right - x, CANVAS_EDGE) - edgeStep(x - box.left, CANVAS_EDGE);
        const before = row.scrollLeft;
        if (step !== 0) row.scrollLeft += step;
        moved ||= row.scrollLeft !== before;
      }
      // The column is found by where the pointer is across, not by what is under it: the trail floats
      // over the top of the first columns, and that is exactly where a column scrolls up.
      const column =
        [...(row?.querySelectorAll<HTMLElement>('.gcol') ?? [])].find((col) => {
          const box = col.getBoundingClientRect();
          return x >= box.left && x < box.right;
        }) ?? null;
      if (column) {
        const box = column.getBoundingClientRect();
        const step = edgeStep(box.bottom - y, COLUMN_EDGE) - edgeStep(y - box.top, COLUMN_EDGE);
        const before = column.scrollTop;
        if (step !== 0) column.scrollTop += step;
        moved ||= column.scrollTop !== before;
      }
      return moved;
    },
    [canvas]
  );

  // The ghost mounts with the drag; put it where the pointer already is.
  useLayoutEffect(() => {
    place();
  }, [view, place]);

  // Never leave listeners or a frame behind when the view goes away.
  useLayoutEffect(
    () => () => {
      const s = session.current;
      if (!s) return;
      session.current = null;
      cancelAnimationFrame(s.frame);
      s.detach();
    },
    []
  );

  const onHeadPointerDown = useCallback(
    (ref: string, event: ReactPointerEvent<HTMLElement>) => {
      if (readOnly || session.current || event.button !== 0 || event.pointerType === 'touch' || isInteractive(event.target)) return;

      const s: Session = {
        ref,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        dragging: false,
        cancelled: false,
        over: null,
        placement: null,
        preview: null,
        frame: 0,
        detach: () => {},
      };
      session.current = s;
      // Keep the pointer's moves and release on this card even when it leaves the window.
      event.currentTarget.setPointerCapture(event.pointerId);

      const loop = () => {
        if (session.current !== s || s.cancelled) return;
        if (scrollEdges(s.x, s.y)) refresh();
        s.frame = requestAnimationFrame(loop);
      };

      const end = (swallow: boolean) => {
        if (session.current !== s) return;
        session.current = null;
        cancelAnimationFrame(s.frame);
        s.detach();
        if (s.dragging) {
          setView(null);
          if (swallow) swallowNextClick();
        }
      };

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== s.pointerId || s.cancelled) return;
        s.x = e.clientX;
        s.y = e.clientY;
        if (!s.dragging) {
          if (Math.hypot(s.x - s.startX, s.y - s.startY) < THRESHOLD) return;
          const section = getSection(getState().spec, s.ref);
          if (!section) return end(false);
          s.dragging = true;
          window.getSelection()?.removeAllRanges();
          setView({ ref: s.ref, title: section.title, fromLevel: section.level, over: null, placement: null, preview: null });
          s.frame = requestAnimationFrame(loop);
        }
        place();
        refresh();
      };

      const onUp = (e: PointerEvent) => {
        if (e.pointerId !== s.pointerId) return;
        if (!s.dragging) return end(false);
        if (s.cancelled) return end(true);
        s.x = e.clientX;
        s.y = e.clientY;
        refresh();
        const target = s.over;
        const placement = s.placement;
        const valid = s.preview !== null && s.preview.ok;
        end(true);
        if (valid && target && placement) void dropSection(s.ref, target, placement);
      };

      const onCancel = (e: PointerEvent) => {
        if (e.pointerId === s.pointerId) end(true);
      };

      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (!s.dragging) return end(false);
        // Keep following until the button is let go, so that release is swallowed too.
        s.cancelled = true;
        s.over = null;
        s.placement = null;
        s.preview = null;
        setView(null);
      };

      const onBlur = () => end(s.dragging);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', onBlur);
      s.detach = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('blur', onBlur);
      };
    },
    [readOnly, refresh, place, scrollEdges]
  );

  const drop = view?.over && view.placement ? { ref: view.over, mark: (view.preview?.ok ? view.placement : 'refused') as DropMark } : null;
  const parentRef = view?.preview?.ok ? view.preview.parentRef : null;

  return { view, ghost, onHeadPointerDown, drop, parentRef };
}
