import { assign, fromPromise, setup, type SnapshotFrom } from 'xstate';

export interface EditorContext {
  /** The text the editor opened with: what a save is checked against. */
  base: string;
  draft: string;
}

export type EditorEvent = { type: 'CHANGE'; draft: string } | { type: 'SAVE' } | { type: 'DISCARD' };

export const editorMachine = setup({
  types: { context: {} as EditorContext, events: {} as EditorEvent, input: {} as { initial: string } },
  actors: {
    /** Writes the draft. Resolves true when it landed. Provided by the component. */
    save: fromPromise<boolean, EditorContext>(async () => false),
  },
  actions: {
    /** Closes the editor without saving. Provided by the component. */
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
    // SAVE and CHANGE are not handled here on purpose: one save at a time, and the text being saved is the text on screen.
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

/**
 * The draft to save when the editor is left without Save or Discard; null when there is nothing to keep.
 * This is a function rather than an event because `useMachine` stops its actor before the component's own
 * unmount cleanup runs, so an event sent from there would be dropped; the last snapshot still answers.
 */
export function draftToKeep(snapshot: SnapshotFrom<typeof editorMachine>): string | null {
  return snapshot.matches('editing') && snapshot.context.draft !== snapshot.context.base ? snapshot.context.draft : null;
}
