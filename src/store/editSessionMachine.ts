import { assign, fromPromise, setup, type ActorRefFrom, type SnapshotFrom } from 'xstate';
import { titleText, type SectionDraft } from '../lib/sectionDraft';

export type SaveOutcome = { saved: true } | { saved: false; reason: string | null };

export type Destination =
  | { to: 'section'; ref: string | null; scroll: boolean }
  | { to: 'edit'; ref: string }
  | { to: 'chapter'; key: string }
  | { to: 'view'; view: 'ledger' | 'compare' }
  | { to: 'layout'; layout: 'columns' }
  | { to: 'run'; id: string }
  | { to: 'rest' };

export interface EditSessionContext extends SectionDraft {
  opened: SectionDraft;
  destination: Destination | null;
  refusal: string | null;
}

export type EditSessionEvent =
  | { type: 'TITLE'; value: string }
  | { type: 'BODY'; value: string }
  | { type: 'SAVE' }
  | { type: 'LEAVE'; destination: Destination }
  | { type: 'ESCAPE' }
  | { type: 'DISCARD' }
  | { type: 'KEEP' }
  | { type: 'CLOSE' };

export const editSessionMachine = setup({
  types: { context: {} as EditSessionContext, events: {} as EditSessionEvent, input: {} as SectionDraft },
  actors: {
    save: fromPromise<SaveOutcome, SectionDraft>(async () => ({ saved: false, reason: null })),
  },
  actions: {
    ended: () => {},
    depart: (_, _params: { destination: Destination | null }) => {},
  },
  guards: {
    changed: ({ context }) => context.title !== context.opened.title || context.body !== context.opened.body,
    unchanged: ({ context }) => context.title === context.opened.title && context.body === context.opened.body,
    untitled: ({ context }) => titleText(context.title) === '',
  },
}).createMachine({
  id: 'editSession',
  context: ({ input }) => ({
    title: input.title,
    body: input.body,
    opened: { title: input.title, body: input.body },
    destination: null,
    refusal: null,
  }),
  initial: 'editing',
  on: {
    CLOSE: { target: '.closed', actions: assign({ destination: null }) },
  },
  states: {
    editing: {
      initial: 'writing',
      on: {
        TITLE: { target: '.writing', actions: assign({ title: ({ event }) => event.value }) },
        BODY: { target: '.writing', actions: assign({ body: ({ event }) => event.value }) },
        SAVE: [{ guard: 'untitled', target: '.untitled' }, { guard: 'changed', target: 'saving' }, { target: 'closed' }],
        LEAVE: [
          { guard: 'unchanged', target: 'closed', actions: assign({ destination: ({ event }) => event.destination }) },
          { guard: 'untitled', target: '.untitled' },
          { target: 'saving', actions: assign({ destination: ({ event }) => event.destination }) },
        ],
        ESCAPE: [{ guard: 'changed', target: '.confirmingDiscard' }, { target: 'closed' }],
        DISCARD: [{ guard: 'changed', target: '.confirmingDiscard' }, { target: 'closed' }],
      },
      states: {
        writing: {},
        untitled: {},
        refused: {
          exit: assign({ refusal: null }),
        },
        confirmingDiscard: {
          on: {
            ESCAPE: '#editSession.closed',
            DISCARD: '#editSession.closed',
            KEEP: 'writing',
          },
        },
      },
    },
    saving: {
      on: {
        LEAVE: { actions: assign({ destination: ({ event }) => event.destination }) },
      },
      invoke: {
        src: 'save',
        input: ({ context }) => ({ title: context.title, body: context.body }),
        onDone: [
          { guard: ({ event }) => event.output.saved, target: 'closed' },
          {
            target: 'editing.refused',
            actions: assign({ destination: null, refusal: ({ event }) => (event.output.saved ? null : event.output.reason) }),
          },
        ],
        onError: {
          target: 'editing.refused',
          actions: assign({ destination: null, refusal: ({ event }) => (event.error instanceof Error && event.error.message ? event.error.message : null) }),
        },
      },
    },
    closed: {
      type: 'final',
      entry: [{ type: 'ended' }, { type: 'depart', params: ({ context }) => ({ destination: context.destination }) }],
    },
  },
});

export type EditSessionActor = ActorRefFrom<typeof editSessionMachine>;
export type EditSessionSnapshot = SnapshotFrom<typeof editSessionMachine>;

export function hasUnsavedText(snapshot: EditSessionSnapshot): boolean {
  if (snapshot.matches('closed')) return false;
  const { title, body, opened } = snapshot.context;
  return title !== opened.title || body !== opened.body;
}
