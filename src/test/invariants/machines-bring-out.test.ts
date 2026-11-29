// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPromise } from 'xstate';
import { bringOutMachine } from '../../features/margin/bringOutMachine';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, walkMachine, type WalkSnapshot } from './machineWalk';

const bring = () => Promise.resolve(true);

const walk = walkMachine({
  machine: bringOutMachine.provide({ actors: { bring: fromPromise<boolean, () => Promise<boolean>>(({ input }) => input()) } }),
  input: { bring },
  events: [{ type: 'BRING_OUT' }, { type: 'RESET' }],
  replies: {
    bring: {
      done: [true, false],
      error: [new Error('The container was nowhere to be found'), new Error(''), 'not an error'],
    },
  },
  rest: (snapshot) => hasState(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

describe('bringing work out of its container', () => {
  it('reaches every phase it can be in', () => {
    expect(walk.snapshots.size).toBe(5);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'BRING_OUT',
        'RESET',
        'xstate.done.actor.0.bringOut.bringingOut',
        'xstate.error.actor.0.bringOut.bringingOut',
      ])
    ).toEqual([]);
  });

  it('holds a failure message only while the bringing out has failed', () => {
    expect(
      breaches(walk, (snapshot) => hasState(snapshot, 'failed') || context(snapshot).error === null)
    ).toEqual([]);
  });

  it('never shows an empty failure message', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          context(snapshot).error === null ||
          (typeof context(snapshot).error === 'string' && context(snapshot).error.length > 0)
      )
    ).toEqual([]);
  });

  it('fails quietly when the bring reports there was nothing to bring', () => {
    const quiet = walk.edges.filter(
      (edge) => edge.event.type === 'xstate.done.actor.0.bringOut.bringingOut' && (edge.event as any).output === false
    );
    expect(quiet.length).toBeGreaterThan(0);
    expect(quiet.every((edge) => context(walk.snapshots.get(edge.to) as WalkSnapshot).error === null)).toBe(true);
  });

  it('ends in failure only after a bring that did not succeed', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => (hasState(to, 'failed') ? hasState(from, 'bringingOut') : true))
    ).toEqual([]);
  });

  it('ignores a second bring-out request while one is running', () => {
    let ignored = 0;
    expect(
      edgeBreaches(walk, (edge, from) => {
        if (edge.event.type !== 'BRING_OUT') return true;
        if (!hasState(from, 'bringingOut')) return true;
        ignored += 1;
        return edge.from === edge.to;
      })
    ).toEqual([]);
    expect(ignored).toBeGreaterThan(0);
  });

  it('forgets the failure and returns to idle wherever a reset is sent', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) => (edge.event.type === 'RESET' ? hasState(to, 'idle') && context(to).error === null : true)
      )
    ).toEqual([]);
    expect(walk.edges.some((edge) => edge.event.type === 'RESET' && hasState(walk.snapshots.get(edge.from) as WalkSnapshot, 'failed'))).toBe(true);
  });

  it('keeps the same bring function for the whole session', () => {
    expect(edgeBreaches(walk, (edge, from, to) => context(from).bring === context(to).bring)).toEqual([]);
  });

  it('can always be brought back to rest', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });
});
