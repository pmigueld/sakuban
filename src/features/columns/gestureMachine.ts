import { and, assign, forwardTo, fromCallback, setup } from 'xstate';
import type { Placement } from '../../core';
import type { DropPreview } from '../../lib/drop';

/** How far the pointer must travel before a press becomes a pan. Less than this stays an ordinary click. */
const PAN_THRESHOLD = 3;
/** How far it must travel before a press on a card's header becomes a drag. */
const DRAG_THRESHOLD = 4;

/** Where a press went down, and where the canvas and the column under it were scrolled at that moment. */
export interface Press {
  pointerId: number;
  /** 0 is the primary button, 1 the middle one. */
  button: number;
  x: number;
  y: number;
  left: number;
  top: number;
  column: HTMLElement | null;
}

/** What a drop would do right now: the card under the pointer, the placement, and the preview of it. */
export interface Aim {
  over: string;
  placement: Placement;
  preview: DropPreview;
}

export type GestureEvent =
  | { type: 'PAN_PRESS'; press: Press }
  | { type: 'HEAD_PRESS'; ref: string; press: Press }
  /** `buttons` is absent on the moves the drag's auto-scroll reports itself. */
  | { type: 'MOVE'; x: number; y: number; buttons?: number; aim: Aim | null }
  /** `aim` is what is under the pointer where it was let go, hit-tested then: the column may have scrolled since the last move. */
  | { type: 'RELEASE'; aim?: Aim | null }
  | { type: 'CANCEL' }
  | { type: 'ESCAPE' }
  | { type: 'BLUR' };

export interface GestureContext {
  /** Set by every press; null only while idle, before the first one. */
  press: Press | null;
  /** The section being dragged, set by a press on its header. */
  ref: string | null;
  /** Where the pointer was at the last move of a drag. */
  x: number;
  y: number;
  aim: Aim | null;
}

/**
 * Everything a gesture on the columns canvas can be: a pan of the desk, or a drag of a card by its
 * header. The two exclude each other, so they are branches of one chart. The phase of a gesture is
 * the state; nothing here is a flag.
 *
 * Text selection is blocked in one place: `pressed`, from the press until the gesture is over. The
 * DOM work, the listeners and the auto-scroll are provided by the component; this file only decides.
 */
export const canvasGestureMachine = setup({
  types: { context: {} as GestureContext, events: {} as GestureEvent },
  actors: {
    /** Reports the moves, the release, Escape and a lost window while the press lasts. Provided by the component. */
    windowListeners: fromCallback<GestureEvent, { pointerId: number; ref: string | null }, GestureEvent>(() => {}),
    /** Scrolls the canvas and the column near their edges while a card is dragged. Provided by the component. */
    autoScroll: fromCallback<GestureEvent, { x: number; y: number; ref: string | null }, GestureEvent>(() => {}),
    /** Swallows the one click the browser fires for the release that ended a gesture. Provided by the component. */
    clickSwallow: fromCallback<GestureEvent, { type: 'click' | 'auxclick' }>(() => {}),
  },
  actions: {
    blockSelection: () => {},
    allowSelection: () => {},
    clearSelection: () => {},
    capturePointer: () => {},
    markPanning: () => {},
    markDragging: () => {},
    unmark: () => {},
    panBy: () => {},
    moveGhost: () => {},
    drop: () => {},
  },
  guards: {
    /** A move with no button held: the press was released where the page could not see it. */
    released: ({ event }) => event.type === 'MOVE' && event.buttons === 0,
    pastPan: ({ context, event }) => travel(context, event) >= PAN_THRESHOLD,
    pastDrag: ({ context, event }) => travel(context, event) >= DRAG_THRESHOLD,
    /** Whether the dragged section still exists. Provided by the component. */
    sectionExists: () => true,
    aimed: ({ event }) => event.type === 'MOVE' && event.aim?.preview.ok === true,
    /** Let go over a valid place: the release's own aim when it has one, else the last move's. */
    releasedOnTarget: ({ context, event }) => event.type === 'RELEASE' && (event.aim === undefined ? context.aim : event.aim)?.preview.ok === true,
    refused: ({ event }) => event.type === 'MOVE' && event.aim !== null && event.aim.preview.ok === false,
  },
}).createMachine({
  id: 'canvasGesture',
  context: { press: null, ref: null, x: 0, y: 0, aim: null },
  initial: 'idle',
  states: {
    idle: {
      id: 'idle',
      on: {
        PAN_PRESS: {
          target: 'pressed.pan.pending',
          actions: assign({ press: ({ event }) => event.press, ref: null, aim: null }),
        },
        HEAD_PRESS: {
          target: 'pressed.drag.pending',
          actions: assign({ press: ({ event }) => event.press, ref: ({ event }) => event.ref, aim: null }),
        },
      },
    },

    pressed: {
      // Every entry names its branch, so this default is never taken; XState needs one all the same.
      initial: 'pan',
      entry: 'blockSelection',
      exit: 'allowSelection',
      invoke: {
        src: 'windowListeners',
        input: ({ context }) => ({ pointerId: context.press?.pointerId ?? -1, ref: context.ref }),
      },
      states: {
        pan: {
          initial: 'pending',
          states: {
            pending: {
              on: {
                MOVE: [
                  { guard: 'released', target: '#idle' },
                  { guard: 'pastPan', target: 'active', actions: 'panBy' },
                ],
                RELEASE: '#idle',
                CANCEL: '#idle',
                // The window lost: its release will happen where the page cannot see it.
                BLUR: '#idle',
              },
            },
            active: {
              entry: ['clearSelection', 'capturePointer', 'markPanning'],
              exit: 'unmark',
              on: {
                MOVE: { actions: 'panBy' },
                RELEASE: '#settling',
                CANCEL: '#settling',
                BLUR: '#settling',
              },
            },
          },
        },

        drag: {
          initial: 'pending',
          states: {
            pending: {
              on: {
                // The move that crosses the threshold already has its aim: it enters the child that aim names.
                MOVE: [
                  { guard: 'released', target: '#idle' },
                  {
                    guard: and(['pastDrag', 'sectionExists', 'aimed']),
                    target: 'active.aimed',
                    actions: assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: ({ event }) => event.aim }),
                  },
                  {
                    guard: and(['pastDrag', 'sectionExists', 'refused']),
                    target: 'active.refused',
                    actions: assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: ({ event }) => event.aim }),
                  },
                  {
                    guard: and(['pastDrag', 'sectionExists']),
                    target: 'active.nowhere',
                    actions: assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: null }),
                  },
                  // Past the threshold, but the section is gone: there is nothing to drag.
                  { guard: 'pastDrag', target: '#idle' },
                ],
                RELEASE: '#idle',
                CANCEL: '#idle',
                ESCAPE: '#idle',
                BLUR: '#idle',
              },
            },
            active: {
              entry: ['clearSelection', 'markDragging'],
              exit: 'unmark',
              invoke: {
                id: 'autoScroll',
                src: 'autoScroll',
                input: ({ context }) => ({ x: context.x, y: context.y, ref: context.ref }),
              },
              initial: 'nowhere',
              states: {
                nowhere: {},
                aimed: {},
                refused: {},
              },
              on: {
                MOVE: [
                  // Let go where the page could not see it: nothing is dropped.
                  { guard: 'released', target: '#settling' },
                  {
                    guard: 'aimed',
                    target: '.aimed',
                    actions: [assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: ({ event }) => event.aim }), 'moveGhost', forwardTo('autoScroll')],
                  },
                  {
                    guard: 'refused',
                    target: '.refused',
                    actions: [assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: ({ event }) => event.aim }), 'moveGhost', forwardTo('autoScroll')],
                  },
                  {
                    target: '.nowhere',
                    actions: [assign({ x: ({ event }) => event.x, y: ({ event }) => event.y, aim: null }), 'moveGhost', forwardTo('autoScroll')],
                  },
                ],
                RELEASE: [
                  {
                    guard: 'releasedOnTarget',
                    target: '#settling',
                    actions: [assign({ aim: ({ context, event }) => (event.type === 'RELEASE' && event.aim !== undefined ? event.aim : context.aim) }), 'drop'],
                  },
                  { target: '#settling' },
                ],
                CANCEL: '#settling',
                BLUR: '#settling',
                ESCAPE: 'cancelled',
              },
            },
            // Escape: the drag shows nothing and drops nothing, but the press is still held, so
            // selection stays blocked until the button is let go.
            cancelled: {
              on: {
                MOVE: { guard: 'released', target: '#settling' },
                RELEASE: '#settling',
                CANCEL: '#settling',
                BLUR: '#settling',
              },
            },
          },
        },
      },
    },

    // The release fires a click, or an auxclick for the middle button. That click is swallowed by
    // the invoked actor; the zero-delay timer then ends the state, so the next click is not swallowed.
    settling: {
      id: 'settling',
      invoke: {
        src: 'clickSwallow',
        input: ({ context }) => ({ type: context.press?.button === 1 ? ('auxclick' as const) : ('click' as const) }),
      },
      after: { 0: '#idle' },
      on: {
        PAN_PRESS: {
          target: 'pressed.pan.pending',
          actions: assign({ press: ({ event }) => event.press, ref: null, aim: null }),
        },
        HEAD_PRESS: {
          target: 'pressed.drag.pending',
          actions: assign({ press: ({ event }) => event.press, ref: ({ event }) => event.ref, aim: null }),
        },
      },
    },
  },
});

/** How far the pointer has come from where the press went down. */
function travel(context: GestureContext, event: GestureEvent): number {
  if (event.type !== 'MOVE' || !context.press) return 0;
  return Math.hypot(event.x - context.press.x, event.y - context.press.y);
}
