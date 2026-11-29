// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import { documentRevealMachine, READING_LINE, type RevealTarget } from '../../features/document/revealMachine';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, pathIs, serialize, walkMachine, type WalkEvent, type WalkSnapshot } from './machineWalk';

const box = {
  querySelector: () => null,
  getBoundingClientRect: () => ({ top: 0 }),
  scrollTop: 0,
} as unknown as HTMLElement;

const byIndex: RevealTarget = { box, index: 12, behavior: 'auto' };
const smooth: RevealTarget = { box, index: 3, behavior: 'smooth' };

const events: WalkEvent[] = [
  { type: 'REVEAL', target: byIndex },
  { type: 'REVEAL', target: smooth },
  { type: 'SETTLED' },
  { type: 'INTERRUPT' },
];

const walk = walkMachine({
  machine: documentRevealMachine.provide({
    actors: { settling: fromCallback<{ type: 'SETTLED' } | { type: 'INTERRUPT' }, RevealTarget>(() => {}) },
    actions: { scrollByIndex: () => {} },
  }),
  events,
  recordActions: true,
  rest: (snapshot) => hasState(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

describe('revealing a section by its row', () => {
  it('reaches both phases a reveal can be in', () => {
    expect(walk.snapshots.size).toBe(3);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(eventTypesWithoutEdges(walk, ['REVEAL', 'SETTLED', 'INTERRUPT'])).toEqual([]);
  });

  it('scrolls by index whenever a reveal begins or is replaced, and never while idle', () => {
    expect(
      edgeBreaches(walk, (edge, _from, to) => {
        const beginning = edge.event.type === 'REVEAL';
        return edge.actions.includes('scrollByIndex') === beginning && (beginning || pathIs(to, 'idle'));
      })
    ).toEqual([]);
  });

  it('holds the target it was asked for until it settles, and forgets it after', () => {
    expect(
      breaches(walk, (snapshot) => {
        if (hasState(snapshot, 'revealing')) return context(snapshot).target !== null;
        return pathIs(snapshot, 'idle') && context(snapshot).target === null;
      })
    ).toEqual([]);
  });

  it('a newer reveal replaces the target the older one held', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'REVEAL') return true;
        const target = (edge.event as Record<string, any>).target as RevealTarget;
        if (hasState(to, 'idle') && hasState(from, 'idle')) return false;
        return serialize(context(to).target) === serialize(target);
      })
    ).toEqual([]);
  });

  it('a user’s scroll ends the reveal and forgets the target', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'INTERRUPT' || edge.from === edge.to) return true;
        return hasState(from, 'revealing') && pathIs(to, 'idle') && context(to).target === null;
      })
    ).toEqual([]);
  });

  it('the reading line sits below the top of the view', () => {
    expect(READING_LINE).toBeGreaterThan(0);
  });
});
