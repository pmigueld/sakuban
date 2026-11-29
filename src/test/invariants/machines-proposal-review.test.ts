import { describe, expect, it } from 'bun:test';
import { fromPromise } from 'xstate';
import type { Proposal } from '../../core';
import type { ProposalApplyOutcome } from '../../store/actions';
import {
  ProposalApplyRequest,
  ProposalReviewInput,
  proposalReviewMachine,
} from '../../features/margin/proposalReviewMachine';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, walkMachine, type WalkSnapshot } from './machineWalk';

const proposal = (current: string): Proposal => ({
  key: '01-engine.md#runs',
  kind: 'change',
  path: '01-engine.md',
  sectionId: 'runs',
  title: 'Runs',
  base: '## Runs\n\nA run is one model.',
  current,
  proposed: '## Runs\n\nA run is one model implementing one slice.',
  insert: null,
  beforeId: null,
  edited: true,
});

const START = proposal('## Runs\n\nA run is one model, in one worktree.');
const MOVED = proposal('## Runs\n\nA run is one model, and one worktree only.');

const actor = fromPromise<ProposalApplyOutcome, ProposalApplyRequest>(() => new Promise(() => {}));
const declineActor = fromPromise<boolean, () => Promise<boolean>>(() => new Promise(() => {}));
const apply = () => Promise.resolve('applied' as const);
const decline = () => Promise.resolve(true);
const replies = {
  apply: { done: ['applied', 'refused', 'stale'], error: [new Error('The server did not answer')] },
  decline: { done: [true, false], error: [new Error('The decision could not be saved')] },
};
const rest = (snapshot: WalkSnapshot) =>
  hasState(snapshot, 'reviewing') || hasState(snapshot, 'done') || hasState(snapshot, 'declined');
const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;
const machine = proposalReviewMachine.provide({ actors: { apply: actor, decline: declineActor } });

const events = [
  { type: 'ACCEPT' },
  { type: 'DECLINE' },
  { type: 'ACCEPT', consented: true },
  { type: 'CHOOSE', index: 0, choice: 'mine' as const },
  { type: 'CHOOSE', index: 1, choice: 'theirs' as const },
  { type: 'CHOOSE', index: 1, choice: 'both' as const },
  { type: 'APPLY' },
  { type: 'BACK' },
  { type: 'REVIEW' },
  { type: 'REFRESH', proposal: MOVED, conflicts: 2 },
];

const overlapping = walkMachine({
  machine,
  input: { proposal: START, conflicts: 2, apply, decline } satisfies ProposalReviewInput,
  events,
  replies,
  rest,
});

const clean = walkMachine({
  machine,
  input: { proposal: START, conflicts: 0, apply, decline } satisfies ProposalReviewInput,
  events: [
    { type: 'ACCEPT' },
    { type: 'ACCEPT', consented: true },
    { type: 'BACK' },
    { type: 'REVIEW' },
    { type: 'REFRESH', proposal: MOVED, conflicts: 0 },
  ],
  replies,
  rest,
});

const eventNames = [
  'ACCEPT',
  'DECLINE',
  'CHOOSE',
  'APPLY',
  'BACK',
  'REVIEW',
  'REFRESH',
  'xstate.done.actor.0.proposalReview.applying',
  'xstate.error.actor.0.proposalReview.applying',
  'xstate.done.actor.0.proposalReview.declining',
  'xstate.error.actor.0.proposalReview.declining',
];

describe('reviewing a proposal with overlapping edits', () => {
  it('reaches every phase: reviewing, choosing, applying, declining, done, declined, refused and stale', () => {
    expect(overlapping.deadNodeIds).toEqual([]);
    expect(eventTypesWithoutEdges(overlapping, eventNames)).toEqual([]);
  });

  it('asks for a choice before applying whenever there is an overlap', () => {
    const accepts = overlapping.edges.filter((edge) => edge.event.type === 'ACCEPT');
    expect(accepts.length).toBeGreaterThan(0);
    expect(
      edgeBreaches(overlapping, (edge, from, to) => (edge.event.type === 'ACCEPT' && hasState(from, 'reviewing') ? hasState(to, 'choosing') : true))
    ).toEqual([]);
  });

  it('applies only once every overlapping part has a choice', () => {
    const applied = overlapping.edges.filter((edge) => hasState(edge.toSnapshot, 'applying') && !hasState(edge.fromSnapshot, 'applying'));
    expect(applied.length).toBeGreaterThan(0);
    expect(
      applied.every((edge) => {
        const choices = context(edge.toSnapshot).choices as Array<string | null>;
        return choices.length === 2 && choices.every((choice) => choice !== null);
      })
    ).toBe(true);
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (edge.event.type !== 'APPLY' || !hasState(to, 'applying')) return true;
        const choices = context(to).choices as Array<string | null>;
        return choices.length === 2 && choices.every((choice) => choice !== null);
      })
    ).toEqual([]);
  });

  it('changes only the part a choice names', () => {
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (edge.event.type !== 'CHOOSE' || !hasState(from, 'choosing')) return true;
        const event = edge.event as any;
        const before = context(from).choices as Array<string | null>;
        const after = context(to).choices as Array<string | null>;
        return before.length === after.length && before.every((choice, index) => (index === event.index ? after[index] === event.choice : after[index] === choice));
      })
    ).toEqual([]);
    expect(overlapping.edges.some((edge) => edge.event.type === 'CHOOSE')).toBe(true);
  });

  it('returns to reviewing only through a choice or a fresh review, and keeps the text it was given', () => {
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (hasState(to, 'reviewing') && !hasState(from, 'reviewing')) return edge.event.type === 'BACK' || edge.event.type === 'REVIEW';
        return true;
      })
    ).toEqual([]);
    expect(overlapping.edges.some((edge) => edge.event.type === 'REVIEW' && !hasState(edge.fromSnapshot, 'reviewing'))).toBe(true);
  });

  it('leaves the text it was given in every state a refresh can arrive', () => {
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (edge.event.type !== 'REFRESH') return true;
        const event = edge.event as any;
        return context(to).proposal === event.proposal && context(to).conflicts === event.conflicts;
      })
    ).toEqual([]);
  });

  it('goes stale only when the text changed under the choices or the applying found it changed', () => {
    const into = overlapping.edges.filter((edge) => hasState(edge.toSnapshot, 'stale') && !hasState(edge.fromSnapshot, 'stale'));
    expect(into.length).toBeGreaterThan(0);
    expect(
      into.every((edge) => {
        if (edge.event.type === 'REFRESH') {
          const event = edge.event as any;
          return context(edge.toSnapshot).proposal === event.proposal;
        }
        return edge.event.type === 'xstate.done.actor.0.proposalReview.applying' && (edge.event as any).output === 'stale';
      })
    ).toBe(true);
  });

  it('finishes only after an applying that reported it was applied', () => {
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (!hasState(to, 'done') || hasState(from, 'done')) return true;
        return edge.event.type === 'xstate.done.actor.0.proposalReview.applying' && (edge.event as any).output === 'applied';
      })
    ).toEqual([]);
    expect(overlapping.edges.some((edge) => hasState(edge.toSnapshot, 'done'))).toBe(true);
  });

  it('refuses only after an applying that failed, and can be reviewed again', () => {
    const into = overlapping.edges.filter(
      (edge) => hasState(edge.toSnapshot, 'refused') && !hasState(edge.fromSnapshot, 'refused') && hasState(edge.fromSnapshot, 'applying')
    );
    expect(into.length).toBeGreaterThan(0);
    expect(
      into.every((edge) => {
        if (edge.event.type === 'xstate.error.actor.0.proposalReview.applying') return true;
        return edge.event.type === 'xstate.done.actor.0.proposalReview.applying' && (edge.event as any).output !== 'applied' && (edge.event as any).output !== 'stale';
      })
    ).toBe(true);
    expect(overlapping.edges.some((edge) => edge.event.type === 'REVIEW' && hasState(edge.fromSnapshot, 'refused'))).toBe(true);
  });

  it('declines only from reading, and only finishes once the decision was recorded', () => {
    expect(
      edgeBreaches(overlapping, (edge, from, to) => {
        if (edge.event.type !== 'DECLINE') return true;
        return hasState(from, 'reviewing') ? hasState(to, 'declining') : edge.from === edge.to;
      })
    ).toEqual([]);
    const finished = overlapping.edges.filter((edge) => hasState(edge.toSnapshot, 'declined') && !hasState(edge.fromSnapshot, 'declined'));
    expect(finished.length).toBeGreaterThan(0);
    expect(
      finished.every(
        (edge) => edge.event.type === 'xstate.done.actor.0.proposalReview.declining' && (edge.event as any).output === true
      )
    ).toBe(true);
    const failed = overlapping.edges.filter(
      (edge) => hasState(edge.toSnapshot, 'refused') && !hasState(edge.fromSnapshot, 'refused') && hasState(edge.fromSnapshot, 'declining')
    );
    expect(failed.length).toBeGreaterThan(0);
    expect(
      failed.every((edge) => {
        if (edge.event.type === 'xstate.error.actor.0.proposalReview.declining') return true;
        return edge.event.type === 'xstate.done.actor.0.proposalReview.declining' && (edge.event as any).output === false;
      })
    ).toBe(true);
  });

  it('holds no state of its own beyond the text, the choices, the consent and the two decisions', () => {
    expect(
      breaches(overlapping, (snapshot) => {
        const keys = Object.keys(context(snapshot)).sort();
        return keys.join(',') === ['apply', 'choices', 'conflicts', 'consented', 'decline', 'proposal'].join(',');
      })
    ).toEqual([]);
    expect(edgeBreaches(overlapping, (edge, from, to) => context(from).apply === context(to).apply)).toEqual([]);
    expect(edgeBreaches(overlapping, (edge, from, to) => context(from).decline === context(to).decline)).toEqual([]);
  });

  it('can always be brought back to rest', () => {
    expect(overlapping.unreachableFromRest).toEqual([]);
  });
});

describe('reviewing a proposal whose text does not overlap', () => {
  it('applies at once, never entering the chooser', () => {
    expect(clean.activeNodeIds).not.toContain('proposalReview.choosing');
    const accepts = clean.edges.filter((edge) => edge.event.type === 'ACCEPT' && hasState(edge.fromSnapshot, 'reviewing'));
    expect(accepts.length).toBeGreaterThan(0);
    expect(accepts.every((edge) => hasState(edge.toSnapshot, 'applying'))).toBe(true);
  });

  it('still reaches done, refused and stale', () => {
    expect(clean.activeNodeIds).toEqual(expect.arrayContaining(['proposalReview.done', 'proposalReview.refused', 'proposalReview.stale']));
    expect(clean.unreachableFromRest).toEqual([]);
  });
});
