import { assign, fromPromise, setup } from 'xstate';
import type { MergeChoice, Proposal } from '../../core';
import type { ProposalApplyOutcome } from '../../store/actions';

export type ProposalApply = (
  proposal: Proposal,
  options: { choices: MergeChoice[] | null; consented: boolean }
) => Promise<ProposalApplyOutcome>;

export interface ProposalReviewInput {
  proposal: Proposal;
  conflicts: number;
  apply: ProposalApply;
  decline: () => Promise<boolean>;
}

export interface ProposalReviewContext {
  proposal: Proposal;
  conflicts: number;
  choices: Array<MergeChoice | null>;
  consented: boolean;
  apply: ProposalApply;
  decline: () => Promise<boolean>;
}

type ProposalReviewEvent =
  | { type: 'ACCEPT'; consented?: boolean }
  | { type: 'DECLINE' }
  | { type: 'CHOOSE'; index: number; choice: MergeChoice }
  | { type: 'APPLY' }
  | { type: 'BACK' }
  | { type: 'REVIEW' }
  | { type: 'REFRESH'; proposal: Proposal; conflicts: number };

export interface ProposalApplyRequest {
  proposal: Proposal;
  choices: MergeChoice[] | null;
  consented: boolean;
  apply: ProposalApply;
}

const sameProposal = (a: Proposal, b: Proposal): boolean =>
  a.key === b.key &&
  a.kind === b.kind &&
  a.path === b.path &&
  a.sectionId === b.sectionId &&
  a.base === b.base &&
  a.current === b.current &&
  a.proposed === b.proposed &&
  a.insert === b.insert &&
  a.beforeId === b.beforeId &&
  a.edited === b.edited;

const chosen = (choices: ReadonlyArray<MergeChoice | null>): MergeChoice[] =>
  choices.filter((choice): choice is MergeChoice => choice !== null);

export const proposalReviewMachine = setup({
  types: {
    context: {} as ProposalReviewContext,
    events: {} as ProposalReviewEvent,
    input: {} as ProposalReviewInput,
  },
  actors: {
    apply: fromPromise<ProposalApplyOutcome, ProposalApplyRequest>(async ({ input }) =>
      input.apply(input.proposal, { choices: input.choices, consented: input.consented })
    ),
    decline: fromPromise<boolean, () => Promise<boolean>>(({ input }) => input()),
  },
  actions: {
    takeConsent: assign({
      consented: ({ event }) => event.type === 'ACCEPT' && event.consented === true,
    }),
    startChoices: assign({
      choices: ({ context }) => Array.from({ length: context.conflicts }, () => null),
    }),
    choose: assign({
      choices: ({ context, event }) =>
        event.type === 'CHOOSE' ? context.choices.map((choice, index) => (index === event.index ? event.choice : choice)) : context.choices,
    }),
    refresh: assign({
      proposal: ({ context, event }) => (event.type === 'REFRESH' ? event.proposal : context.proposal),
      conflicts: ({ context, event }) => (event.type === 'REFRESH' ? event.conflicts : context.conflicts),
    }),
  },
  guards: {
    overlapping: ({ context }) => context.conflicts > 0,
    settled: ({ context }) =>
      context.choices.length === context.conflicts && context.choices.every((choice) => choice !== null),
    touched: ({ context, event }) =>
      event.type === 'REFRESH' && (context.conflicts !== event.conflicts || !sameProposal(context.proposal, event.proposal)),
  },
}).createMachine({
  id: 'proposalReview',
  context: ({ input }) => ({
    proposal: input.proposal,
    conflicts: input.conflicts,
    choices: [],
    consented: false,
    apply: input.apply,
    decline: input.decline,
  }),
  initial: 'reviewing',
  states: {
    reviewing: {
      on: {
        ACCEPT: [
          { guard: 'overlapping', target: 'choosing', actions: ['takeConsent', 'startChoices'] },
          { target: 'applying', actions: 'takeConsent' },
        ],
        REFRESH: { actions: 'refresh' },
        DECLINE: 'declining',
      },
    },
    choosing: {
      on: {
        CHOOSE: { actions: 'choose' },
        APPLY: { guard: 'settled', target: 'applying' },
        BACK: 'reviewing',
        REFRESH: [
          { guard: 'touched', target: 'stale', actions: 'refresh' },
          { actions: 'refresh' },
        ],
      },
    },
    applying: {
      on: {
        REFRESH: { actions: 'refresh' },
      },
      invoke: {
        src: 'apply',
        input: ({ context }) => ({
          proposal: context.proposal,
          choices: context.conflicts > 0 ? chosen(context.choices) : null,
          consented: context.consented,
          apply: context.apply,
        }),
        onDone: [
          { guard: ({ event }) => event.output === 'applied', target: 'done' },
          { guard: ({ event }) => event.output === 'stale', target: 'stale' },
          { target: 'refused' },
        ],
        onError: 'refused',
      },
    },
    declining: {
      on: {
        REFRESH: { actions: 'refresh' },
      },
      invoke: {
        src: 'decline',
        input: ({ context }) => context.decline,
        onDone: [{ guard: ({ event }) => event.output, target: 'declined' }, { target: 'refused' }],
        onError: 'refused',
      },
    },
    done: {
      on: {
        REFRESH: { actions: 'refresh' },
      },
    },
    declined: {
      on: {
        REFRESH: { actions: 'refresh' },
      },
    },
    refused: {
      on: {
        REVIEW: 'reviewing',
        REFRESH: { actions: 'refresh' },
      },
    },
    stale: {
      on: {
        REVIEW: 'reviewing',
        REFRESH: { actions: 'refresh' },
      },
    },
  },
});
