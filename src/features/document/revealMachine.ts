import { assign, fromCallback, setup } from 'xstate';

export const READING_LINE = 72;
const MAX_FRAMES = 30;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const OWNS_ITS_KEYS =
  '[role="menu"], [role="menubar"], [role="listbox"], [role="combobox"], [role="tablist"], [role="tree"], [role="radiogroup"], [role="toolbar"], [role="dialog"], [role="alertdialog"], .draft';

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

export interface RevealTarget {
  box: HTMLElement;
  index: number;
  behavior: ScrollBehavior;
}

export type RevealEvent = { type: 'REVEAL'; target: RevealTarget } | { type: 'SETTLED' } | { type: 'INTERRUPT' };

export const documentRevealMachine = setup({
  types: { context: {} as { target: RevealTarget | null }, events: {} as RevealEvent },
  actors: {
    settling: fromCallback<{ type: 'SETTLED' } | { type: 'INTERRUPT' }, RevealTarget>(({ input, sendBack }) => {
      let frames = 0;
      let previousTop = input.box.scrollTop;
      let frame = 0;
      const stop = () => sendBack({ type: 'INTERRUPT' });
      const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (!SCROLL_KEYS.has(event.key)) return;
        if (typing(event.target)) return;
        if (event.target instanceof Element && event.target.closest(OWNS_ITS_KEYS)) return;
        stop();
      };
      input.box.addEventListener('wheel', stop, { passive: true });
      input.box.addEventListener('pointerdown', stop, true);
      input.box.addEventListener('touchstart', stop, { passive: true });
      window.addEventListener('keydown', onKey);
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
          if (!moving) {
            input.box.scrollTop = top + offset - READING_LINE;
            if (input.box.scrollTop === top) {
              sendBack({ type: 'SETTLED' });
              return;
            }
          }
        }
        frames++;
        if (frames > MAX_FRAMES) {
          sendBack({ type: 'SETTLED' });
          return;
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      return () => {
        cancelAnimationFrame(frame);
        input.box.removeEventListener('wheel', stop);
        input.box.removeEventListener('pointerdown', stop, true);
        input.box.removeEventListener('touchstart', stop);
        window.removeEventListener('keydown', onKey);
      };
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
        INTERRUPT: { target: 'idle', actions: assign({ target: null }) },
      },
    },
  },
});
