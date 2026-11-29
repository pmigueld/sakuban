import { assign, fromCallback, setup } from 'xstate';

export const ALIGN_PASS_LIMIT = 8;

export interface AlignRequest {
  refs: string[] | null;
  resting: boolean;
  behavior: ScrollBehavior;
}

export type ColumnAlignEvent = ({ type: 'ALIGN' } & AlignRequest) | { type: 'TICK' } | { type: 'INTERRUPT' };

interface AlignContext extends AlignRequest {
  passes: number;
}

export const columnAlignMachine = setup({
  types: { context: {} as AlignContext, events: {} as ColumnAlignEvent },
  actors: {
    frames: fromCallback<{ type: 'TICK' }>(({ sendBack }) => {
      let frame = 0;
      const tick = () => {
        sendBack({ type: 'TICK' });
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(frame);
    }),
  },
  actions: {
    take: assign(({ event }) =>
      event.type === 'ALIGN' ? { refs: event.refs, resting: event.resting, behavior: event.behavior, passes: 0 } : {}
    ),
    scroll: () => {},
    count: assign({ passes: ({ context }) => context.passes + 1 }),
  },
  guards: {
    mounted: () => true,
    finished: () => true,
  },
}).createMachine({
  id: 'columnAlign',
  context: { refs: null, resting: true, behavior: 'auto', passes: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        ALIGN: [
          { guard: 'mounted', target: 'idle', actions: ['take', 'scroll'] },
          { target: 'settling', actions: ['take', 'scroll'] },
        ],
      },
    },
    settling: {
      invoke: { src: 'frames' },
      on: {
        ALIGN: [
          { guard: 'mounted', target: 'idle', actions: ['take', 'scroll'] },
          { target: 'settling', reenter: true, actions: ['take', 'scroll'] },
        ],
        TICK: [
          { guard: 'finished', target: 'idle' },
          { actions: ['count', 'scroll'] },
        ],
        INTERRUPT: { target: 'idle' },
      },
    },
  },
});
