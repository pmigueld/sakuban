// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPromise } from 'xstate';
import { resourceMachine } from '../../lib/resourceMachine';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, walkMachine, type WalkSnapshot } from './machineWalk';

const load = () => Promise.resolve('value');

const walk = walkMachine({
  machine: resourceMachine.provide({ actors: { read: fromPromise<unknown, () => Promise<unknown>>(({ input }) => input()) } }),
  input: { key: 'k', load },
  events: [
    { type: 'RESET', key: 'a' },
    { type: 'RESET', key: 'b' },
    { type: 'REFRESH' },
  ],
  replies: {
    read: { done: ['one', 'two'], error: [new Error('The server said no'), new Error(''), 'not an error'] },
  },
  rest: (snapshot) => hasState(snapshot, 'ready') || hasState(snapshot, 'failed'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

describe('a resource that is read from the server', () => {
  it('reaches every phase of a read', () => {
    expect(walk.snapshots.size).toBe(33);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'RESET',
        'REFRESH',
        'xstate.done.actor.0.resource.loading',
        'xstate.done.actor.0.resource.refreshing',
        'xstate.error.actor.0.resource.loading',
        'xstate.error.actor.0.resource.refreshing',
      ])
    ).toEqual([]);
  });

  it('a ready resource is loaded and holds no error', () => {
    expect(
      breaches(
        walk,
        (snapshot) => !hasState(snapshot, 'ready') || (context(snapshot).loaded === true && context(snapshot).error === null)
      )
    ).toEqual([]);
  });

  it('a failed resource always explains itself', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          !hasState(snapshot, 'failed') ||
          (typeof context(snapshot).error === 'string' && context(snapshot).error.length > 0)
      )
    ).toEqual([]);
  });

  it('holds data only once it has loaded', () => {
    expect(
      breaches(walk, (snapshot) => context(snapshot).loaded === true || context(snapshot).data === undefined)
    ).toEqual([]);
  });

  it('never forgets loaded data except when it is reset to another key', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(context(from).loaded === true && context(to).loaded === false) || edge.event.type === 'RESET'
      )
    ).toEqual([]);
  });

  it('a reset starts the new key from nothing', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'RESET') return true;
        return (
          hasState(to, 'loading') &&
          context(to).key === (edge.event as Record<string, unknown>).key &&
          context(to).data === undefined &&
          context(to).loaded === false &&
          context(to).error === null
        );
      })
    ).toEqual([]);
  });

  it('only a reset switches the key, and the reader never changes', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          context(from).load === context(to).load && (context(from).key === context(to).key || edge.event.type === 'RESET')
      )
    ).toEqual([]);
  });

  it('a refresh keeps what is on screen while it reads again', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !hasState(to, 'refreshing') ||
          (context(to).data === context(from).data && context(to).loaded === context(from).loaded)
      )
    ).toEqual([]);
  });

  it('a refresh that fails keeps the last good data', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!hasState(from, 'refreshing') || !hasState(to, 'failed')) return true;
        return context(to).data === context(from).data && context(to).loaded === true;
      })
    ).toEqual([]);
  });

  it('can always reach a state that shows something', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });

  it('a read in flight holds no error from an earlier one', () => {
    expect(
      breaches(
        walk,
        (snapshot) =>
          (!hasState(snapshot, 'loading') && !hasState(snapshot, 'refreshing')) || context(snapshot).error === null
      )
    ).toEqual([]);
  });
});
