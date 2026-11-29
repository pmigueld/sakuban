// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPromise } from 'xstate';
import { runLaunchMachine } from '../../features/margin/runLaunchMachine';
import type { RunScope, RunTarget } from '../../core';
import { breaches, edgeBreaches, hasState, walkMachine, type WalkSnapshot } from './machineWalk';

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

  it('holds no state of its own beyond the start it is running', () => {
    expect(breaches(walk, (snapshot) => Object.keys(context(snapshot)).length === 0)).toEqual([]);
  });

  it('enters starting only from idle', () => {
    expect(
      edgeBreaches(walk, (edge, from) => (edge.event.type === 'START' ? hasState(from, 'idle') : true))
    ).toEqual([]);
  });

  it('ignores a second start while one is in flight', () => {
    const starts = walk.edges.filter((edge) => edge.event.type === 'START');
    expect(starts.every((edge) => hasState(walk.snapshots.get(edge.from) as WalkSnapshot, 'idle'))).toBe(true);
  });

  it('returns to idle whichever way the start settles', () => {
    const settled = walk.edges.filter((edge) => hasState(walk.snapshots.get(edge.from) as WalkSnapshot, 'starting'));
    expect(settled.length).toBe(3);
    expect(
      edgeBreaches(walk, (edge, from, to) => (hasState(from, 'starting') ? hasState(to, 'idle') : true))
    ).toEqual([]);
  });

  it('can always be used again', () => {
    expect(walk.restKeys.length).toBe(1);
    expect(walk.unreachableFromRest).toEqual([]);
  });
});
