// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPromise } from 'xstate';
import { runLaunchMachine } from '../../features/margin/runLaunchMachine';
import type { RunScope, RunTarget } from '../../core';
import { breaches, edgeBreaches, eventTypesWithoutEdges, hasState, walkMachine, type WalkSnapshot } from './machineWalk';

type Launch = { ref: string; scope: RunScope; targets: RunTarget[] };

const launch: Launch = { ref: '01-intro#goals', scope: 'slice', targets: [] };

const walk = walkMachine({
  machine: runLaunchMachine.provide({ actors: { start: fromPromise<boolean, Launch>(() => new Promise(() => {})) } }),
  events: [{ type: 'START', launch }],
  replies: { start: { done: [true, false], error: [new Error('The server refused the run')] } },
  rest: (snapshot) => hasState(snapshot, 'idle'),
});

const context = (snapshot: WalkSnapshot) => snapshot.context as Record<string, any>;

describe('the run launcher', () => {
  it('reaches only the two phases it has', () => {
    expect(walk.snapshots.size).toBe(2);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'START',
        'xstate.done.actor.0.runLaunch.starting',
        'xstate.error.actor.0.runLaunch.starting',
      ])
    ).toEqual([]);
  });

  it('holds no state of its own beyond the start it is running', () => {
    expect(breaches(walk, (snapshot) => Object.keys(context(snapshot)).length === 0)).toEqual([]);
  });

  it('enters starting only from idle', () => {
    let entered = 0;
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'START') return true;
        if (!hasState(from, 'idle')) return edge.from === edge.to;
        entered += 1;
        return hasState(to, 'starting');
      })
    ).toEqual([]);
    expect(entered).toBeGreaterThan(0);
  });

  it('ignores a second start while one is in flight', () => {
    const starts = walk.edges.filter(
      (edge) => edge.event.type === 'START' && hasState(edge.fromSnapshot, 'starting')
    );
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.every((edge) => edge.from === edge.to)).toBe(true);
  });

  it('returns to idle whichever way the start settles', () => {
    const settled = walk.edges.filter(
      (edge) => hasState(edge.fromSnapshot, 'starting') && edge.event.type !== 'START'
    );
    expect(settled.length).toBe(3);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (!hasState(from, 'starting') || edge.event.type === 'START') return true;
        return hasState(to, 'idle');
      })
    ).toEqual([]);
  });

  it('can always be used again', () => {
    expect(walk.restKeys.length).toBe(1);
    expect(walk.unreachableFromRest).toEqual([]);
  });
});
