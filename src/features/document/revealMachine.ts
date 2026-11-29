import { assign, fromCallback, setup } from 'xstate';

export const READING_LINE = 72;
const MAX_FRAMES = 30;

export interface RevealTarget {
  box: HTMLElement;
  index: number;
  behavior: ScrollBehavior;
}

export type RevealEvent = { type: 'REVEAL'; target: RevealTarget } | { type: 'SETTLED' };

export const documentRevealMachine = setup({
  types: { context: {} as { target: RevealTarget | null }, events: {} as RevealEvent },
  actors: {
    settling: fromCallback<{ type: 'SETTLED' }, RevealTarget>(({ input, sendBack }) => {
      let frames = 0;
      let previousTop = input.box.scrollTop;
      let frame = 0;
      const tick = () => {
        const row = input.box.querySelector<HTMLElement>(`[data-doc-row="${input.index}"]`);
        const top = input.box.scrollTop;
        const moving = Math.abs(top - previousTop) > 0.5;
        previousTop = top;
        if (row) {
          const offset = row.getBoundingClientRect().top - input.box.getBoundingClientRect().top;
          if (Math.abs(offset - READING_LINE) <= 1) {
            sendBack({ type: 'SETTLED' });
            return;
          }
          if (!moving) input.box.scrollTop = top + offset - READING_LINE;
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
  id: 'documentReveal',
  context: { target: null },
  initial: 'idle',
  states: {
    idle: {
      on: {
        REVEAL: {
          target: 'revealing',
          actions: assign({ target: ({ event }) => event.target }),
        },
      },
    },
    revealing: {
      entry: 'scrollByIndex',
      invoke: {
        src: 'settling',
        input: ({ context }) => context.target!,
        onDone: { target: 'idle', actions: assign({ target: null }) },
      },
      on: {
        REVEAL: {
          target: 'revealing',
          reenter: true,
          actions: assign({ target: ({ event }) => event.target }),
        },
        SETTLED: { target: 'idle', actions: assign({ target: null }) },
      },
    },
  },
});
