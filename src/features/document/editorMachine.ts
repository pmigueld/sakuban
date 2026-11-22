import { assign, fromPromise, setup, type SnapshotFrom } from 'xstate';

export interface EditorContext {
  base: string;
  draft: string;
}

export type EditorEvent = { type: 'CHANGE'; draft: string } | { type: 'SAVE' } | { type: 'DISCARD' };

export const editorMachine = setup({
  types: { context: {} as EditorContext, events: {} as EditorEvent, input: {} as { initial: string } },
  actors: {
    save: fromPromise<boolean, EditorContext>(async () => false),
  },
  actions: {
    discard: () => {},
  },
}).createMachine({
  id: 'editor',
  context: ({ input }) => ({ base: input.initial, draft: input.initial }),
  initial: 'editing',
  states: {
    editing: {
      on: {
        CHANGE: { actions: assign({ draft: ({ event }) => event.draft }) },
        SAVE: 'saving',
        DISCARD: { target: 'closed', actions: 'discard' },
      },
    },
    saving: {
      invoke: {
        src: 'save',
        input: ({ context }) => context,
        onDone: [{ guard: ({ event }) => event.output === true, target: 'closed' }, { target: 'editing' }],
        onError: 'editing',
      },
      on: { DISCARD: { target: 'closed', actions: 'discard' } },
    },
    closed: { type: 'final' },
  },
});

export function draftToKeep(snapshot: SnapshotFrom<typeof editorMachine>): string | null {
  return snapshot.matches('editing') && snapshot.context.draft !== snapshot.context.base ? snapshot.context.draft : null;
}
