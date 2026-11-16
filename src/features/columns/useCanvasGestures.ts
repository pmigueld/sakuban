import { useActorRef, useSelector } from '@xstate/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { type SnapshotFrom, fromCallback } from 'xstate';
import { placementAt, previewDrop } from '../../lib/drop';
import { dropSection } from '../../store/actions';
import { getState } from '../../store/store';
import { isInteractive } from '../document/SectionBlock';
import { type Aim, type Press, canvasGestureMachine } from './gestureMachine';

/** Auto-scroll: sideways within this many pixels of the canvas edge, along a column within this many of its ends. */
const CANVAS_EDGE = 56;
const COLUMN_EDGE = 72;
const MAX_STEP = 18;
/** Where the ghost sits relative to the pointer, so it does not hide what is under it. */
const GHOST_OFFSET = 14;

export type DropMark = 'before' | 'after' | 'child' | 'refused';
export type AimState = 'nowhere' | 'aimed' | 'refused';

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

/** How fast an edge scrolls at a distance from it: zero outside the zone, faster towards the edge. */
function edgeStep(distance: number, zone: number): number {
  if (distance >= zone) return 0;
  return Math.min(MAX_STEP, Math.ceil(((zone - distance) / zone) * MAX_STEP));
}

/** Where the press went down, and the scroll it starts from. */
function pressAt(root: HTMLElement, event: Pick<PointerEvent, 'pointerId' | 'button' | 'clientX' | 'clientY'>, column: HTMLElement | null): Press {
  return {
    pointerId: event.pointerId,
    button: event.button,
    x: event.clientX,
    y: event.clientY,
    left: root.scrollLeft,
    top: column?.scrollTop ?? 0,
    column,
  };
}

/** Selection is blocked for the whole document while a gesture is held, not only inside the canvas. */
function preventSelect(event: Event): void {
  event.preventDefault();
}

/** Scrolls the canvas sideways near its edges and the column under the pointer near its ends. True if anything moved. */
function scrollEdges(canvas: HTMLElement | null, x: number, y: number): boolean {
  let moved = false;
  if (canvas) {
    const box = canvas.getBoundingClientRect();
    const step = edgeStep(box.right - x, CANVAS_EDGE) - edgeStep(x - box.left, CANVAS_EDGE);
    const before = canvas.scrollLeft;
    if (step !== 0) canvas.scrollLeft += step;
    moved ||= canvas.scrollLeft !== before;
  }
  // The column is found by where the pointer is across, not by what is under it: the trail floats
  // over the top of the first columns, and that is exactly where a column scrolls up.
  const column =
    [...(canvas?.querySelectorAll<HTMLElement>('.gcol') ?? [])].find((col) => {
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
}

/** Moves the ghost to the pointer. It writes the transform itself; React never sees the position. */
function placeGhost(element: HTMLElement, x: number, y: number): void {
  element.style.transform = `translate(${x + GHOST_OFFSET}px, ${y + GHOST_OFFSET}px)`;
}

/**
 * What a drop of `ref` at the pointer would do, or why it is refused. The card under the pointer is
 * found with the browser's own hit test. The preview is kept while the same card and placement stay
 * under the pointer, so a move that changes nothing does not recompute the plan.
 */
function makeAimAt(): (ref: string, x: number, y: number) => Aim | null {
  let last: { ref: string; over: string; placement: Aim['placement']; aim: Aim } | null = null;
  return (ref, x, y) => {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>('.gcard[data-ref]') ?? null;
    const over = card?.dataset.ref;
    if (!card || !over) return null;
    const placement = placementAt(card.getBoundingClientRect(), x, y);
    if (last && last.ref === ref && last.over === over && last.placement === placement) return last.aim;
    const aim: Aim = { over, placement, preview: previewDrop(getState().spec, ref, over, placement) };
    last = { ref, over, placement, aim };
    return aim;
  };
}

type Snapshot = SnapshotFrom<typeof canvasGestureMachine>;

/** Where the pointer is aimed while a drag is active; null outside a drag, and after Escape. */
function dragAimState(s: Snapshot): AimState | null {
  if (s.matches({ pressed: { drag: { active: 'aimed' } } })) return 'aimed';
  if (s.matches({ pressed: { drag: { active: 'refused' } } })) return 'refused';
  if (s.matches({ pressed: { drag: { active: 'nowhere' } } })) return 'nowhere';
  return null;
}

/** What the view reads. Each returns a primitive, so a move re-renders only what its value changed. */
const selectors = {
  aimState: dragAimState,
  dragRef: (s: Snapshot) => (dragAimState(s) ? s.context.ref : null),
  dropRef: (s: Snapshot) => {
    const state = dragAimState(s);
    return state === 'aimed' || state === 'refused' ? (s.context.aim?.over ?? null) : null;
  },
  dropMark: (s: Snapshot): DropMark | null => {
    const state = dragAimState(s);
    if (state === 'aimed') return s.context.aim?.placement ?? null;
    return state === 'refused' ? 'refused' : null;
  },
  parentRef: (s: Snapshot) => {
    const preview = dragAimState(s) === 'aimed' ? s.context.aim?.preview : undefined;
    return preview?.ok ? preview.parentRef : null;
  },
  ghostText: (s: Snapshot) => (dragAimState(s) ? (s.context.aim?.preview.text ?? null) : null),
  ghostLevel: (s: Snapshot) => {
    const preview = dragAimState(s) === 'aimed' ? s.context.aim?.preview : undefined;
    return preview?.ok ? preview.level : null;
  },
};

/**
 * The canvas's pan and card drag, as one statechart (see `gestureMachine.ts`). The hook keeps only
 * what the DOM needs: the listeners the chart asks for, the scrolling and the ghost. The chart decides
 * the phase; this hook never checks it by hand except to ask the chart for what the view shows.
 */
export function useCanvasGestures({ canvas, readOnly }: { canvas: RefObject<HTMLDivElement | null>; readOnly: boolean }) {
  const ghost = useRef<HTMLDivElement | null>(null);

  // Built once: the actions and actors close over refs only, so they never go stale.
  const [logic] = useState(() => {
    const aimAt = makeAimAt();
    return canvasGestureMachine.provide({
      actions: {
        blockSelection: () => {
          document.documentElement.setAttribute('data-gesture', 'pressed');
          document.addEventListener('selectstart', preventSelect, true);
        },
        allowSelection: () => {
          document.removeEventListener('selectstart', preventSelect, true);
          document.documentElement.removeAttribute('data-gesture');
        },
        clearSelection: () => window.getSelection()?.removeAllRanges(),
        capturePointer: ({ context }) => {
          if (context.press) canvas.current?.setPointerCapture(context.press.pointerId);
        },
        markPanning: () => document.documentElement.setAttribute('data-gesture', 'panning'),
        markDragging: () => document.documentElement.setAttribute('data-gesture', 'dragging'),
        unmark: () => document.documentElement.setAttribute('data-gesture', 'pressed'),
        panBy: ({ context, event }) => {
          const root = canvas.current;
          const press = context.press;
          if (!root || !press || event.type !== 'MOVE') return;
          const dx = event.x - press.x;
          const dy = event.y - press.y;
          root.scrollLeft = press.left - dx;
          if (press.column) press.column.scrollTop = press.top - dy;
        },
        moveGhost: ({ context }) => {
          if (ghost.current) placeGhost(ghost.current, context.x, context.y);
        },
        drop: ({ context }) => {
          if (context.ref && context.aim) void dropSection(context.ref, context.aim.over, context.aim.placement);
        },
      },
      actors: {
        windowListeners: fromCallback(({ input, sendBack }) => {
          const ours = (event: PointerEvent) => event.pointerId === input.pointerId;
          const onMove = (event: PointerEvent) => {
            if (!ours(event)) return;
            const aim = input.ref === null ? null : aimAt(input.ref, event.clientX, event.clientY);
            sendBack({ type: 'MOVE', x: event.clientX, y: event.clientY, buttons: event.buttons, aim });
          };
          // A drag's release is hit-tested where it happens: what is under a still pointer changes when a column scrolls.
          const onRelease = (event: PointerEvent) => {
            if (!ours(event)) return;
            sendBack(input.ref === null ? { type: 'RELEASE' } : { type: 'RELEASE', aim: aimAt(input.ref, event.clientX, event.clientY) });
          };
          const onCancel = (event: PointerEvent) => {
            if (ours(event)) sendBack({ type: 'CANCEL' });
          };
          // The capture is lost after every release, when the gesture has already moved on; lost any other
          // way (the element under it re-rendered, the page took it), it cancels: a release would drop the card.
          const onLost = (event: PointerEvent) => {
            if (ours(event)) sendBack({ type: 'CANCEL' });
          };
          const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            sendBack({ type: 'ESCAPE' });
          };
          const onBlur = () => sendBack({ type: 'BLUR' });
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onRelease);
          window.addEventListener('pointercancel', onCancel);
          window.addEventListener('lostpointercapture', onLost);
          window.addEventListener('keydown', onKey, true);
          window.addEventListener('blur', onBlur);
          return () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onRelease);
            window.removeEventListener('pointercancel', onCancel);
            window.removeEventListener('lostpointercapture', onLost);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('blur', onBlur);
          };
        }),
        autoScroll: fromCallback(({ input, sendBack, receive }) => {
          // The pointer's place as the chart last reported it; the chart forwards each move.
          let at = { x: input.x, y: input.y };
          receive((event) => {
            if (event.type === 'MOVE') at = { x: event.x, y: event.y };
          });
          const reaim = () => {
            const aim = input.ref === null ? null : aimAt(input.ref, at.x, at.y);
            sendBack({ type: 'MOVE', x: at.x, y: at.y, aim });
          };
          let frame = 0;
          const loop = () => {
            if (scrollEdges(canvas.current, at.x, at.y)) reaim();
            frame = requestAnimationFrame(loop);
          };
          frame = requestAnimationFrame(loop);
          // A column scrolled any other way (the wheel, a trackpad) moves the cards under a still
          // pointer too: the marks and the ghost follow what is under it now.
          const root = canvas.current;
          root?.addEventListener('scroll', reaim, true);
          return () => {
            cancelAnimationFrame(frame);
            root?.removeEventListener('scroll', reaim, true);
          };
        }),
        clickSwallow: fromCallback(({ input }) => {
          const stop = (event: Event) => {
            event.stopPropagation();
            event.preventDefault();
          };
          window.addEventListener(input.type, stop, true);
          return () => window.removeEventListener(input.type, stop, true);
        }),
      },
    });
  });

  const actor = useActorRef(logic);

  // Stopping an actor does not run its exit actions, so a gesture still under way is ended first:
  // that restores the selection and the page's marks. Layout cleanups run before the actor is stopped.
  useLayoutEffect(
    () => () => {
      actor.send({ type: 'CANCEL' });
    },
    [actor]
  );

  // The canvas's own press: a pan starts on the desk, and on a card's body only with the middle button.
  useEffect(() => {
    const root = canvas.current;
    if (!root) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !isPanStart(target, event.button, event.pointerType)) return;
      // Stops the browser's middle-click autoscroll from starting.
      if (event.button === 1) event.preventDefault();
      actor.send({ type: 'PAN_PRESS', press: pressAt(root, event, target.closest<HTMLElement>('.gcol')) });
    };
    root.addEventListener('pointerdown', onPointerDown);
    return () => root.removeEventListener('pointerdown', onPointerDown);
  }, [actor, canvas]);

  /** A primary-button press on a card's header starts a drag, unless the canvas is read-only or the press is on a control. */
  const onHeadPointerDown = useCallback(
    (ref: string, event: ReactPointerEvent<HTMLElement>) => {
      const root = canvas.current;
      if (!root || readOnly || event.button !== 0 || event.pointerType === 'touch' || isInteractive(event.target)) return;
      // Keep the pointer's moves and release on this card even when it leaves the window.
      event.currentTarget.setPointerCapture(event.pointerId);
      const column = event.currentTarget.closest<HTMLElement>('.gcol');
      actor.send({ type: 'HEAD_PRESS', ref, press: pressAt(root, event, column) });
    },
    [actor, canvas, readOnly]
  );

  /** The ghost mounts once the drag is active, after the pointer has already moved: put it where the pointer is. */
  const ghostRef = useCallback(
    (element: HTMLDivElement | null) => {
      ghost.current = element;
      if (element) {
        const { x, y } = actor.getSnapshot().context;
        placeGhost(element, x, y);
      }
    },
    [actor]
  );

  return {
    onHeadPointerDown,
    ghostRef,
    /** The section being dragged, or null when no drag is under way (including after Escape). */
    dragRef: useSelector(actor, selectors.dragRef),
    /** Where the dragged section is aimed: nowhere, over a valid place, or over a refused one. */
    aimState: useSelector(actor, selectors.aimState),
    ghostText: useSelector(actor, selectors.ghostText),
    ghostLevel: useSelector(actor, selectors.ghostLevel),
    /** The card the drag is aimed at, and the mark it shows. */
    dropRef: useSelector(actor, selectors.dropRef),
    dropMark: useSelector(actor, selectors.dropMark),
    /** The section the dragged one would end up beneath. */
    parentRef: useSelector(actor, selectors.parentRef),
  };
}
