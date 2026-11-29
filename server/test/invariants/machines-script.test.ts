// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import { scriptLifecycle, type ScriptOptions } from '../../runs/scripts.ts';
import {
  breaches,
  edgeBreaches,
  eventTypesWithoutEdges,
  hasState,
  pathIs,
  walkMachine,
  type WalkSnapshot,
} from '../../../src/test/invariants/machineWalk.ts';

const options: ScriptOptions = {
  config: { command: ['echo', 'ready'], timeoutMinutes: 2 },
  cwd: '/work',
  env: {},
  logFile: '/work/setup.log',
  killGraceMs: 100,
};

const walk = walkMachine({
  machine: scriptLifecycle.provide({ actors: { spawn: fromCallback(() => {}), watchGroup: fromCallback(() => {}) } }),
  input: { options },
  events: [
    { type: 'STARTED', pid: 42, outputOffset: 17 },
    { type: 'FAILED', error: 'The command was not found', outputOffset: 17 },
    { type: 'EXITED', code: 0, signal: null },
    { type: 'EXITED', code: 1, signal: null },
    { type: 'EXITED', code: null, signal: 'SIGTERM' },
    { type: 'GROUP_GONE' },
    { type: 'STOP', reason: 'cancelled' },
    { type: 'STOP', reason: 'shutdown' },
  ],
  rest: (state) => hasState(state, 'ended'),
  recordActions: true,
  maxStates: 3000,
});

const context = (state: WalkSnapshot) => state.context as Record<string, any>;

describe('a setup or check command', () => {
  it('reaches every phase of a command’s life', () => {
    expect(walk.snapshots.size).toBe(94);
    expect(walk.deadNodeIds).toEqual([]);
  });

  it('every event these checks name was seen on an edge', () => {
    expect(
      eventTypesWithoutEdges(walk, [
        'STARTED',
        'FAILED',
        'EXITED',
        'STOP',
        'xstate.after.killGrace.script.stopping',
        'xstate.after.timeLimit.script.running',
      ])
    ).toEqual([]);
  });

  it('a command’s process id is written once, when it starts, and never changes', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          context(from).pid === context(to).pid ||
          (edge.event.type === 'STARTED' && context(to).pid === (edge.event as Record<string, unknown>).pid)
      )
    ).toEqual([]);
  });

  it('a command that could not start says why and leaves no process behind', () => {
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type !== 'FAILED' || !pathIs(from, 'starting')) return true;
        const carried = edge.event as Record<string, unknown>;
        return (
          context(to).failure === carried.error &&
          context(to).outputOffset === carried.outputOffset &&
          context(to).pid === null
        );
      })
    ).toEqual([]);
  });

  it('a stop is remembered in one of the three ways a command can be stopped', () => {
    expect(
      breaches(
        walk,
        (state) =>
          context(state).stopBecause === null ||
          ['cancelled', 'shutdown', 'timeout'].includes(context(state).stopBecause)
      )
    ).toEqual([]);
  });

  it('the first stop is the one the command remembers', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          context(from).stopBecause === null || context(to).stopBecause === context(from).stopBecause
      )
    ).toEqual([]);
  });

  it('a stop that arrives before the process exists waits for the moment it does', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(edge.event.type === 'STOP' && pathIs(from, 'starting')) ||
          edge.from === edge.to ||
          (pathIs(to, 'starting') && context(to).stopBecause === (edge.event as Record<string, unknown>).reason)
      )
    ).toEqual([]);
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(edge.event.type === 'STARTED' && pathIs(from, 'starting') && context(from).stopBecause !== null) ||
          (pathIs(to, 'stopping') && context(to).pid === (edge.event as Record<string, unknown>).pid)
      )
    ).toEqual([]);
  });

  it('a stop once stopping, reaping or ended does nothing', () => {
    const covered = walk.edges.filter(
      (edge) =>
        edge.event.type === 'STOP' &&
        ['stopping', 'reaping'].some((phase) => hasState(edge.fromSnapshot, phase))
    );
    expect(covered.length).toBeGreaterThan(0);
    expect(covered.filter((edge) => edge.from !== edge.to || edge.actions.length > 0)).toEqual([]);
    expect(walk.edges.filter((edge) => pathIs(edge.fromSnapshot, 'ended'))).toEqual([]);
  });

  it('signals the group on the way into stopping or reaping, and kills it only after the grace', () => {
    expect(walk.edges.filter((edge) => edge.actions.includes('signal')).length).toBeGreaterThan(0);
    expect(walk.edges.filter((edge) => edge.actions.includes('kill')).length).toBeGreaterThan(0);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        if (edge.event.type === 'EXITED') return pathIs(to, 'reaping.terming') && edge.actions.includes('signal');
        return edge.actions.includes('signal') === (pathIs(to, 'stopping') && edge.from !== edge.to);
      })
    ).toEqual([]);
    expect(
      edgeBreaches(walk, (edge, from, to) => {
        const stopKill = pathIs(from, 'stopping') && edge.event.type === 'xstate.after.killGrace.script.stopping';
        const reapKill = !pathIs(from, 'reaping.killing') && pathIs(to, 'reaping.killing');
        return edge.actions.includes('kill') === (stopKill || reapKill);
      })
    ).toEqual([]);
  });

  it('gives up on the group only after the leftover wait', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !(context(from).leftBehind === false && context(to).leftBehind === true) ||
          (pathIs(from, 'reaping.killing') && pathIs(to, 'ended'))
      )
    ).toEqual([]);
  });

  it('settles its result exactly once, on the way into ended', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) => edge.actions.includes('finish') === (!pathIs(from, 'ended') && pathIs(to, 'ended'))
      )
    ).toEqual([]);
  });

  it('fixes the output offset when the process starts and never moves it afterwards', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          context(from).outputOffset === context(to).outputOffset ||
          (['STARTED', 'FAILED'].includes(edge.event.type) &&
            context(to).outputOffset === (edge.event as Record<string, unknown>).outputOffset)
      )
    ).toEqual([]);
  });

  it('records an exit code and a signal only from an exit report, and never both', () => {
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          edge.event.type === 'EXITED' ||
          (context(from).exitCode === context(to).exitCode && context(from).signal === context(to).signal)
      )
    ).toEqual([]);
    expect(
      breaches(walk, (state) => !(context(state).exitCode !== null && context(state).signal !== null))
    ).toEqual([]);
  });

  it('stops a command that runs past its limit with the timeout reason', () => {
    const late = walk.edges.filter((edge) => edge.event.type.startsWith('xstate.after.timeLimit'));
    expect(late.length).toBeGreaterThan(0);
    expect(
      edgeBreaches(
        walk,
        (edge, from, to) =>
          !edge.event.type.startsWith('xstate.after.timeLimit') ||
          (pathIs(from, 'running') && pathIs(to, 'stopping') && context(to).stopBecause === 'timeout')
      )
    ).toEqual([]);
  });

  it('can always reach its end, and every phase is reachable', () => {
    expect(walk.unreachableFromRest).toEqual([]);
  });

  it('a command whose start failed never gains an exit code', () => {
    expect(
      breaches(walk, (state) => context(state).failure === null || context(state).exitCode === null)
    ).toEqual([]);
  });
});
