import { and, assign, forwardTo, fromCallback, setup } from 'xstate';
import type { Placement } from '../../core';
import type { DropPreview } from '../../lib/drop';

const PAN_THRESHOLD = 3;
const DRAG_THRESHOLD = 4;

export interface Press {
  pointerId: number;
  button: number;
  x: number;
  y: number;
  left: number;
  top: number;
  column: HTMLElement | null;
}

export interface Aim {
  over: string;
  placement: Placement;
  preview: DropPreview;
}

export type GestureEvent =
  | { type: 'PAN_PRESS'; press: Press }
  | { type: 'HEAD_PRESS'; ref: string; press: Press }
  | { type: 'MOVE'; x: number; y: number; buttons?: number; aim: Aim | null }
  | { type: 'RELEASE'; aim?: Aim | null }
  | { type: 'CANCEL' }
  | { type: 'ESCAPE' }
  | { type: 'BLUR' };

export interface GestureContext {
  press: Press | null;
  ref: string | null;
  x: number;
  y: number;
  aim: Aim | null;
}

export const canvasGestureMachine = setup({
  types: { context: {} as GestureContext, events: {} as GestureEvent },
  actors: {
    windowListeners: fromCallback<GestureEvent, { pointerId: number; ref: string | null }, GestureEvent>(() => {}),
    autoScroll: fromCallback<GestureEvent, { x: number; y: number; ref: string | null }, GestureEvent>(() => {}),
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
    released: ({ event }) => event.type === 'MOVE' && event.buttons === 0,
    pastPan: ({ context, event }) => travel(context, event) >= PAN_THRESHOLD,
    pastDrag: ({ context, event }) => travel(context, event) >= DRAG_THRESHOLD,
    sectionExists: () => true,
    aimed: ({ event }) => event.type === 'MOVE' && event.aim?.preview.ok === true,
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
      entry: assign({ press: null, ref: null, aim: null }),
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
                BLUR: '#idle',
              },
            },
            active: {
              entry: ['clearSelection', 'capturePointer', 'markPanning'],
              exit: 'unmark',
              on: {
                MOVE: [{ guard: 'released', target: '#settling' }, { actions: 'panBy' }],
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

function travel(context: GestureContext, event: GestureEvent): number {
  if (event.type !== 'MOVE' || !context.press) return 0;
  return Math.hypot(event.x - context.press.x, event.y - context.press.y);
}
