// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import { contentsMoveMachine, type MoveTarget } from '../../features/contents/moveMachine';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, pathIs, serialize, walkMachine, type WalkEvent, type WalkSnapshot } from './machineWalk';

const box = {
  querySelector: () => null,
  getBoundingClientRect: () => ({ top: 0 }),
  scrollTop: 0,
  clientHeight: 600,
} as unknown as HTMLElement;

const position = () => ({ start: 0, size: 26 });

const focusFirst: MoveTarget = { box, index: 3, focus: true, position };
const revealLater: MoveTarget = { box, index: 8, focus: false, position };

const events: WalkEvent[] = [
  { type: 'MOVE', target: focusFirst },
  { type: 'MOVE', target: revealLater },
  { type: 'SETTLED' },
];

const walk = walkMachine({
  machine: contentsMoveMachine.provide({
    actors: { settling: fromCallback<{ type: 'SETTLED' }, MoveTarget>(() => {}) },
    actions: { scrollByIndex: () => {} },
  }),
  events,
  recordActions: true,
  rest: (snapshot) => hasState(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

describe('moving the contents column to a row', () => {
  it('reaches every phase a move can be in', () => {
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(eventTypesWithoutEdges(walk, ['MOVE', 'SETTLED', 'xstate.after.250.contentsMove.waiting'])).toEqual([]);
  });

  it('scrolls by row whenever a move begins or replaces one', () => {
    expect(
      edgeBreaches(walk, (edge, _from, _to) => edge.actions.includes('scrollByIndex') === (edge.event.type === 'MOVE'))
    ).toEqual([]);
  });

  it('holds the target it was asked for until the move settles and the wait ends, and forgets it after', () => {
    expect(
      breaches(walk, (snapshot) => {
        if (hasState(snapshot, 'moving') || hasState(snapshot, 'waiting')) return context(snapshot).target !== null;
        return pathIs(snapshot, 'idle') && context(snapshot).target === null;
      })
    ).toEqual([]);
  });

  it('a newer move replaces the target the older one held', () => {
    expect(
      edgeBreaches(walk, (edge, _from, to) => {
        if (edge.event.type !== 'MOVE') return true;
        return serialize(context(to).target) === serialize((edge.event as Record<string, any>).target);
      })
    ).toEqual([]);
  });

  it('settling keeps the target while it waits, and the wait forgets it', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type === 'SETTLED' && edge.from !== edge.to) {
          return hasState(from, 'moving') && hasState(to, 'waiting') && context(to).target !== null;
        }
        if (edge.event.type === 'xstate.after.250.contentsMove.waiting') return pathIs(to, 'idle') && context(to).target === null;
        return true;
      })
    ).toEqual([]);
  });
});
