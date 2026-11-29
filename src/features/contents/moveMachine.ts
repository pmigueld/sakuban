import { assign, fromCallback, setup } from 'xstate';

const MAX_FRAMES = 24;

export interface MoveTarget {
  box: HTMLElement;
  index: number;
  focus: boolean;
  position: (index: number) => { start: number; size: number } | null;
}

export type MoveEvent = { type: 'MOVE'; target: MoveTarget } | { type: 'SETTLED' };

export const contentsMoveMachine = setup({
  types: { context: {} as { target: MoveTarget | null }, events: {} as MoveEvent },
  actors: {
    settling: fromCallback<{ type: 'SETTLED' }, MoveTarget>(({ input, sendBack }) => {
      let frames = 0;
      let frame = 0;
      const tick = () => {
        const item = input.box.querySelector<HTMLElement>(`[data-contents-row="${input.index}"] [role="treeitem"]`);
        if (input.focus && item && document.activeElement !== item) item.focus({ preventScroll: true });
        const place = input.position(input.index);
        let aligned = false;
        if (place) {
          const top = input.box.scrollTop;
          const bottom = top + input.box.clientHeight;
          if (place.start < top) input.box.scrollTop = place.start;
          else if (place.start + place.size > bottom) input.box.scrollTop = place.start + place.size - input.box.clientHeight;
          else aligned = true;
        }
        if (aligned && (!input.focus || document.activeElement === item)) {
          sendBack({ type: 'SETTLED' });
          return;
        }
        frames++;
        if (frames > MAX_FRAMES) {
          sendBack({ type: 'SETTLED' });
          return;
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(frame);
    }),
  },
  actions: {
    scrollByIndex: () => {},
  },
}).createMachine({
  id: 'contentsMove',
  context: { target: null },
  initial: 'idle',
  states: {
    idle: {
      on: {
        MOVE: {
          target: 'moving',
          actions: assign({ target: ({ event }) => event.target }),
        },
      },
    },
    moving: {
      entry: 'scrollByIndex',
      invoke: {
        src: 'settling',
        input: ({ context }) => context.target!,
        onDone: { target: 'waiting' },
      },
      on: {
        MOVE: {
          target: 'moving',
          reenter: true,
          actions: assign({ target: ({ event }) => event.target }),
        },
        SETTLED: { target: 'waiting' },
      },
    },
    waiting: {
      after: { 250: { target: 'idle', actions: assign({ target: null }) } },
      on: {
        MOVE: {
          target: 'moving',
          actions: assign({ target: ({ event }) => event.target }),
        },
      },
    },
  },
});
