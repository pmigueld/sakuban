// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromCallback } from 'xstate';
import {
  holdsSlot,
  isFollowed,
  runLifecycle,
  type LifecycleInput,
} from '../../runs/lifecycle.ts';
import {
  breaches,
  edgeBreaches,
  hasState,
  pathIs,
  serialize,
  statePath,
  walkMachine,
  type MachineWalk,
  type WalkEvent,
  type WalkSnapshot,
} from '../../../src/test/invariants/machineWalk.ts';

const CANCELLED = { status: 'cancelled', endReason: 'cancelled', error: null };

const events: WalkEvent[] = [
  { type: 'READY' },
  { type: 'LAUNCH' },
  { type: 'STARTED' },
  { type: 'FAILED', error: 'The worktree could not be made', endReason: 'spawn-failed' },
  { type: 'FAILED', error: 'The agent refused to start' },
  { type: 'CANCEL' },
  { type: 'TIMEOUT' },
  { type: 'EXITED' },
  { type: 'FINISHED' },
  { type: 'FINISHED', check: true },
  { type: 'FINISHED', check: false },
  { type: 'SCRIPT_DONE', passed: true, error: null },
  { type: 'SCRIPT_DONE', passed: false, error: 'The install failed' },
  { type: 'SCRIPT_DONE', passed: false, error: null },
];

const machine = runLifecycle.provide({
  actors: { setUp: fromCallback(() => {}), check: fromCallback(() => {}) },
});

const phases: Array<LifecycleInput['from']> = ['preparing', 'waiting', 'running', 'exited'];

const settings = phases.flatMap((from) =>
  [false, true].map((setup) => ({ from, setup, input: { id: 'run-1', from, killGraceMs: 5000, setup } }))
);

const walks: Array<{ from: LifecycleInput['from']; setup: boolean; walk: MachineWalk }> = settings.map((setting) => ({
  from: setting.from,
  setup: setting.setup,
  walk: walkMachine({
    machine,
    input: setting.input,
    events,
    rest: (state) => hasState(state, 'ended'),
    recordActions: true,
    maxStates: 2000,
  }),
}));

const onlyStartedRunsAreChecked = (state: WalkSnapshot, event: WalkEvent) =>
  event.type === 'FINISHED' &&
  event.check === true &&
  !(pathIs(state, 'finishing') && (state.context as Record<string, any>).unstarted === null && (state.context as Record<string, any>).stopReason === null);

const exitedOnlyWhileFollowed = (state: WalkSnapshot, event: WalkEvent) =>
  event.type === 'EXITED' && !isFollowed(state as never);

const contractWalks = settings.map((setting) => ({
  ...setting,
  walk: walkMachine({
    machine,
    input: setting.input,
    events,
    rest: (state) => hasState(state, 'ended'),
    recordActions: true,
    maxStates: 2000,
    skip: (state, event) => onlyStartedRunsAreChecked(state, event) || exitedOnlyWhileFollowed(state, event),
  }),
}));

const context = (state: WalkSnapshot) => state.context as Record<string, any>;
const phaseOf = (state: WalkSnapshot) => statePath(state.value).split('.')[0];

describe('a run’s lifecycle', () => {
  it('reaches every phase from the eight ways a run is picked up', () => {
    expect(walks.map((entry) => entry.walk.snapshots.size)).toEqual([32, 42, 30, 40, 15, 15, 4, 4]);
  });

  it('every event these checks name was seen on an edge', () => {
    const seen = new Set(walks.flatMap((entry) => entry.walk.edges.map((edge) => edge.event.type)));
    expect(events.map((event) => event.type).filter((type) => !seen.has(type))).toEqual([]);
  });

  it('no phase leaves the run unable to end', () => {
    for (const entry of walks) expect(entry.walk.unreachableFromRest).toEqual([]);
  });

  it('every phase is reachable from some pickup point, except taken, which is left before the first snapshot', () => {
    const deadEverywhere = walks.reduce(
      (dead, entry) => dead.filter((id) => entry.walk.deadNodeIds.includes(id)),
      walks[0].walk.deadNodeIds
    );
    expect(deadEverywhere).toEqual(['run.taken']);
  });

  it('a run that never started records how it ended, and only while it is finishing', () => {
    for (const entry of walks) {
      expect(
        breaches(
          entry.walk,
          (state) =>
            context(state).unstarted === null ||
            ['finishing', 'checking', 'ended'].includes(phaseOf(state))
        )
      ).toEqual([]);
      expect(
        edgeBreaches(
          entry.walk,
          (edge, from, to) =>
            !(context(from).unstarted === null && context(to).unstarted !== null) ||
            !['running', 'stopping', 'finishing'].includes(phaseOf(from))
        )
      ).toEqual([]);
      expect(
        breaches(
          entry.walk,
          (state) => {
            const unstarted = context(state).unstarted;
            return (
              unstarted === null ||
              (['cancelled', 'failed'].includes(unstarted.status) && typeof unstarted.endReason === 'string')
            );
          }
        )
      ).toEqual([]);
    }
  });

  it('a stop reason is recorded only on the way into stopping and kept to the end', () => {
    for (const entry of walks) {
      expect(
        breaches(
          entry.walk,
          (state) =>
            (context(state).stopReason === null || ['stopping', 'finishing', 'checking', 'ended'].includes(phaseOf(state))) &&
            (!pathIs(state, 'stopping') || context(state).stopReason !== null)
        )
      ).toEqual([]);
      expect(
        edgeBreaches(entry.walk, (edge, from, to) => !pathIs(to, 'stopping') || context(to).stopReason !== null)
      ).toEqual([]);
    }
  });

  it('the agent is launched only on the way into starting, and starting is never re-entered', () => {
    for (const entry of walks) {
      expect(
        edgeBreaches(
          entry.walk,
          (edge, from, to) =>
            edge.actions.includes('launch') ===
            (!hasState(from, 'starting') && hasState(to, 'starting'))
        )
      ).toEqual([]);
      expect(
        edgeBreaches(
          entry.walk,
          (edge, from, to) =>
            !hasState(to, 'starting') ||
            edge.from === edge.to ||
            hasState(to, 'starting.cancelling') ||
            (hasState(from, 'waiting') || hasState(from, 'settingUp.running'))
        )
      ).toEqual([]);
    }
  });

  it('a cancel before a slot ends the run as cancelled without launching it', () => {
    for (const entry of walks.filter((candidate) => candidate.from === 'preparing' || candidate.from === 'waiting')) {
      const cancels = entry.walk.edges.filter(
        (edge) => edge.event.type === 'CANCEL' && hasState(entry.walk.snapshots.get(edge.from) as WalkSnapshot, 'waiting')
      );
      expect(cancels.length).toBeGreaterThan(0);
      for (const edge of cancels) {
        const to = entry.walk.snapshots.get(edge.to) as WalkSnapshot;
        expect(hasState(to, 'finishing')).toBe(true);
        expect(context(to).unstarted).toEqual(CANCELLED);
        expect(edge.actions.includes('launch')).toBe(false);
      }
    }
  });

  it('a cancel while the agent is being started waits for it to start', () => {
    for (const entry of walks) {
      const cancel = edgeBreaches(
        entry.walk,
        (edge, from, to) =>
          !(edge.event.type === 'CANCEL' && pathIs(from, 'starting.launching')) ||
          (pathIs(to, 'starting.cancelling') && context(to).stopReason === null && !edge.actions.includes('signalStop'))
      );
      expect(cancel).toEqual([]);
      const started = edgeBreaches(
        entry.walk,
        (edge, from, to) =>
          !(edge.event.type === 'STARTED' && pathIs(from, 'starting.cancelling')) ||
          (pathIs(to, 'stopping') && context(to).stopReason === 'cancelled' && edge.actions.includes('signalStop'))
      );
      expect(started).toEqual([]);
    }
  });

  it('a cancel or a timeout after the agent has exited changes nothing', () => {
    let ignored = 0;
    for (const entry of walks) {
      const edges = entry.walk.edges.filter(
        (edge) =>
          ['CANCEL', 'TIMEOUT', 'EXITED'].includes(edge.event.type) &&
          ['finishing', 'ended'].includes(phaseOf(edge.fromSnapshot))
      );
      ignored += edges.length;
      expect(edges.filter((edge) => edge.from !== edge.to || edge.actions.length > 0)).toEqual([]);
      expect(entry.walk.edges.filter((edge) => phaseOf(edge.fromSnapshot) === 'ended')).toEqual([]);
    }
    expect(ignored).toBeGreaterThan(0);
  });

  it('the time limit is only consulted while the agent runs', () => {
    let consulted = 0;
    for (const entry of walks) {
      consulted += entry.walk.edges.filter(
        (edge) =>
          edge.event.type === 'TIMEOUT' &&
          hasState(edge.fromSnapshot, 'running') &&
          pathIs(edge.toSnapshot, 'stopping')
      ).length;
      expect(
        edgeBreaches(entry.walk, (edge, from, to) => {
          if (edge.event.type !== 'TIMEOUT' || (edge.from === edge.to && edge.actions.length === 0)) return true;
          return hasState(from, 'running') && pathIs(to, 'stopping') && context(to).stopReason === 'timeout';
        })
      ).toEqual([]);
    }
    expect(consulted).toBeGreaterThan(0);
  });

  it('a failure always finalises the run as one that did not start', () => {
    let finalised = 0;
    for (const entry of walks) {
      finalised += entry.walk.edges.filter(
        (edge) => edge.event.type === 'FAILED' && hasState(edge.toSnapshot, 'finishing')
      ).length;
      expect(
        edgeBreaches(entry.walk, (edge, from, to) => {
          if (edge.event.type !== 'FAILED' || (edge.from === edge.to && edge.actions.length === 0)) return true;
          const carried = edge.event as Record<string, any>;
          return (
            hasState(to, 'finishing') &&
            serialize(context(to).unstarted) ===
              serialize({ status: 'failed', endReason: carried.endReason ?? 'spawn-failed', error: carried.error })
          );
        })
      ).toEqual([]);
    }
    expect(finalised).toBeGreaterThan(0);
  });

  it('a setup command that fails ends the run with the reason it gave, or a plain one', () => {
    for (const entry of walks) {
      expect(
        edgeBreaches(entry.walk, (edge, from, to) => {
          if (edge.event.type !== 'SCRIPT_DONE' || !pathIs(from, 'settingUp.running')) return true;
          const carried = edge.event as Record<string, any>;
          if (carried.passed) return hasState(to, 'starting');
          return (
            hasState(to, 'finishing') &&
            serialize(context(to).unstarted) ===
              serialize({
                status: 'failed',
                endReason: 'setup-failed',
                error: carried.error ?? 'The setup command failed',
              })
          );
        })
      ).toEqual([]);
    }
  });

  it('a cancel while setup runs stops the command and ends the run as cancelled', () => {
    for (const entry of walks) {
      expect(
        edgeBreaches(
          entry.walk,
          (edge, from, to) =>
            !(edge.event.type === 'CANCEL' && pathIs(from, 'settingUp.running')) ||
            (pathIs(to, 'settingUp.stopping') && edge.actions.includes('xstate.sendTo') && context(to).stopReason === null)
        )
      ).toEqual([]);
      expect(
        edgeBreaches(entry.walk, (edge, from, to) => {
          if (edge.event.type !== 'SCRIPT_DONE' || !pathIs(from, 'settingUp.stopping')) return true;
          return hasState(to, 'finishing') && serialize(context(to).unstarted) === serialize(CANCELLED);
        })
      ).toEqual([]);
    }
  });

  it('a resumed run holds a slot exactly when it had one when the server stopped', () => {
    for (const entry of walks) {
      const initial = entry.walk.snapshots.get(entry.walk.initialKey) as WalkSnapshot;
      const expected = entry.from === 'running' || entry.from === 'exited';
      expect(holdsSlot(initial as never)).toBe(expected);
    }
  });

  it('a run that is being followed holds a slot, and an ended run holds none', () => {
    for (const entry of walks) {
      expect(
        breaches(
          entry.walk,
          (state) =>
            (!isFollowed(state as never) || holdsSlot(state as never)) &&
            (!hasState(state, 'ended') || !holdsSlot(state as never)) &&
            (!hasState(state, 'checking') || holdsSlot(state as never))
        )
      ).toEqual([]);
    }
  });

  it('a run resumed from exited launches nothing', () => {
    for (const entry of walks.filter((candidate) => candidate.from === 'exited')) {
      expect(entry.walk.edges.some((edge) => edge.actions.includes('launch'))).toBe(false);
    }
  });

  it('only a run that started and was not stopped is ever checked', () => {
    for (const entry of contractWalks) {
      expect(entry.walk.snapshots.size).toBeGreaterThan(0);
      expect(
        breaches(
          entry.walk,
          (state) =>
            !hasState(state, 'checking') ||
            (context(state).unstarted === null && context(state).stopReason === null)
        )
      ).toEqual([]);
    }
  });
});
