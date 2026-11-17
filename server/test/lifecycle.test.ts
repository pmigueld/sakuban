// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { afterEach, beforeEach } from 'vitest';
import { SimulatedClock, createActor, createAsyncLogic, types, waitFor, type Actor } from 'xstate-v6';
import {
  canCarryOn,
  hasAgent,
  holdsSlot,
  isFollowed,
  quietClock,
  restoreLifecycle,
  runLifecycle,
  type FinishInput,
  type LifecycleInput,
} from '../runs/lifecycle.ts';

const GRACE = 5000;
const LIMIT = 60_000;

type Machine = typeof runLifecycle;

/** Every effect replaced by a spy. `finish` resolves only when the test says so. */
function fakes() {
  const effects = { launch: vi.fn(), announceStop: vi.fn(), signalStop: vi.fn(), kill: vi.fn(), finish: vi.fn<(input: FinishInput) => void>() };
  let release = () => {};
  const finishing = new Promise<void>((resolve) => (release = resolve));
  const machine = runLifecycle.provide({
    actions: { launch: effects.launch, announceStop: effects.announceStop, signalStop: effects.signalStop, kill: effects.kill },
    actors: {
      finish: createAsyncLogic({
        schemas: { input: types<FinishInput>() },
        run: async ({ input }) => {
          effects.finish(input);
          await finishing;
        },
      }),
    },
  });
  return { effects, machine, release: () => release() };
}

/** A run's lifecycle with every effect replaced by a spy and time under the test's control. */
function life(from: LifecycleInput['from'] = 'preparing') {
  const { effects, machine, release } = fakes();
  const clock = new SimulatedClock();
  const actor = createActor(machine, { input: { id: 'run-1', from, killGraceMs: GRACE, timeLimitMs: LIMIT }, clock });
  actor.start();
  return handle(actor, effects, clock, release);
}

function handle<C>(actor: Actor<Machine>, effects: ReturnType<typeof fakes>['effects'], clock: C, release: () => void) {
  const phase = () => actor.getSnapshot().value;
  const context = () => actor.getSnapshot().context;
  /** Lets the finish under way complete, and waits for the lifecycle to end. */
  const finished = async () => {
    release();
    await waitFor(actor, (s) => s.status === 'done', { timeout: 1000 });
  };
  return { actor, effects, clock, phase, context, finished, send: actor.send.bind(actor) };
}

/** Walks a new run to the phase a test starts from. */
function at<R extends { send: Actor<Machine>['send'] }>(phase: 'waiting' | 'starting' | 'running' | 'stopping' | 'finishing', begin: () => R): R;
function at(phase: 'waiting' | 'starting' | 'running' | 'stopping' | 'finishing'): ReturnType<typeof life>;
function at(phase: 'waiting' | 'starting' | 'running' | 'stopping' | 'finishing', begin: () => { send: Actor<Machine>['send'] } = life) {
  const run = begin();
  run.send({ type: 'READY' });
  if (phase === 'waiting') return run;
  run.send({ type: 'LAUNCH' });
  if (phase === 'starting') return run;
  run.send({ type: 'STARTED' });
  if (phase === 'running') return run;
  if (phase === 'stopping') {
    run.send({ type: 'CANCEL' });
    return run;
  }
  run.send({ type: 'EXITED' });
  return run;
}

/**
 * A lifecycle on the clock the engine uses. XState keeps a timer's deadline across a restore only
 * under the wall clock, so tests of that run on fake timers rather than a simulated clock.
 */
function onWallClock() {
  const { effects, machine, release } = fakes();
  const actor = createActor(machine, { input: { id: 'run-1', from: 'preparing', killGraceMs: GRACE, timeLimitMs: LIMIT }, clock: quietClock });
  actor.start();
  return handle(actor, effects, quietClock, release);
}

/** The server stops, `downMs` pass, and the next server restores what the engine kept on disk. */
async function restart(run: { actor: Actor<Machine> }, downMs: number) {
  const kept = JSON.parse(JSON.stringify(run.actor.getPersistedSnapshot()));
  run.actor.stop();
  vi.setSystemTime(Date.now() + downMs);
  const { effects, machine, release } = fakes();
  const actor = await restoreLifecycle(machine, kept, 'run-1', quietClock);
  if (!actor) throw new Error('The lifecycle was not restored');
  actor.start();
  return handle(actor, effects, quietClock, release);
}

describe('a run’s lifecycle', () => {
  it('goes from a new record to a finished one, doing each thing once', async () => {
    const run = life();
    expect(run.phase()).toBe('preparing');
    run.send({ type: 'READY' });
    expect(run.phase()).toBe('waiting');
    expect(run.effects.launch).not.toHaveBeenCalled();
    run.send({ type: 'LAUNCH' });
    expect(run.phase()).toBe('starting');
    expect(run.effects.launch).toHaveBeenCalledWith('run-1');
    run.send({ type: 'STARTED' });
    expect(run.phase()).toBe('running');
    run.send({ type: 'EXITED' });
    expect(run.phase()).toBe('finishing');
    expect(run.effects.finish).toHaveBeenCalledWith({ id: 'run-1', stopReason: null, unstarted: null });
    await run.finished();
    expect(run.phase()).toBe('ended');

    expect(run.effects.launch).toHaveBeenCalledTimes(1);
    expect(run.effects.finish).toHaveBeenCalledTimes(1);
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    expect(run.effects.kill).not.toHaveBeenCalled();
    expect(run.context()).toMatchObject({ stopReason: null, unstarted: null });
  });

  it('starts the agent only once, and only when it is waiting for a slot', () => {
    const run = life();
    run.send({ type: 'LAUNCH' }); // the worktree is not made yet
    expect(run.phase()).toBe('preparing');
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    run.send({ type: 'LAUNCH' });
    run.send({ type: 'STARTED' });
    run.send({ type: 'LAUNCH' });
    expect(run.effects.launch).toHaveBeenCalledTimes(1);
    expect(run.phase()).toBe('running');
  });

  it('takes up a continuation where it waits, and a run found after a restart where it is', () => {
    expect(life('waiting').phase()).toBe('waiting');

    const followed = life('running');
    expect(followed.phase()).toBe('running');
    expect(followed.effects.launch).not.toHaveBeenCalled();

    const gone = life('exited');
    expect(gone.phase()).toBe('finishing');
    expect(gone.effects.finish).toHaveBeenCalledTimes(1);
    expect(gone.context().unstarted).toBeNull();
  });
});

describe('cancelling', () => {
  it('while the worktree is being made waits for that, then ends the run as cancelled', () => {
    const run = life();
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('preparing');
    expect(run.effects.finish).not.toHaveBeenCalled();
    run.send({ type: 'READY' });
    expect(run.phase()).toBe('finishing');
    expect(run.context().unstarted).toEqual({ status: 'cancelled', endReason: 'cancelled', error: null });
    expect(run.effects.launch).not.toHaveBeenCalled();
  });

  it('while waiting for a slot ends the run without starting it', () => {
    const run = at('waiting');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('finishing');
    expect(run.context().unstarted).toEqual({ status: 'cancelled', endReason: 'cancelled', error: null });
    expect(run.effects.launch).not.toHaveBeenCalled();
    expect(run.effects.signalStop).not.toHaveBeenCalled();
  });

  it('while the agent is being started is kept until there is a process to stop', () => {
    const run = at('starting');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('starting');
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    run.send({ type: 'STARTED' });
    expect(run.phase()).toBe('stopping');
    expect(run.context().stopReason).toBe('cancelled');
    expect(run.effects.announceStop).toHaveBeenCalledTimes(1);
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
  });

  it('a running agent asks it to stop once, however often it is asked', () => {
    const run = at('running');
    run.send({ type: 'CANCEL' });
    run.send({ type: 'CANCEL' });
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('stopping');
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
    expect(run.effects.announceStop).toHaveBeenCalledTimes(1);
    expect(run.effects.announceStop).toHaveBeenCalledWith({ id: 'run-1', reason: 'cancelled' });
    run.send({ type: 'EXITED' });
    expect(run.phase()).toBe('finishing');
    expect(run.context()).toMatchObject({ stopReason: 'cancelled', unstarted: null });
  });

  it('does not turn a run that finished by itself into a cancelled one', async () => {
    const run = at('finishing');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('finishing');
    expect(run.context().stopReason).toBeNull();
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    await run.finished();
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('ended');
    expect(run.effects.finish).toHaveBeenCalledTimes(1);
  });
});

describe('stopping', () => {
  it('kills what is still running after the grace period, and only then', () => {
    const run = at('stopping');
    run.clock.increment(GRACE - 1);
    expect(run.effects.kill).not.toHaveBeenCalled();
    run.clock.increment(1);
    expect(run.effects.kill).toHaveBeenCalledTimes(1);
    expect(run.phase()).toBe('stopping');
    run.clock.increment(GRACE * 10);
    expect(run.effects.kill).toHaveBeenCalledTimes(1);
  });

  it('does not kill an agent that stopped when asked', () => {
    const run = at('stopping');
    run.clock.increment(GRACE / 2);
    run.send({ type: 'EXITED' });
    run.clock.increment(GRACE * 10);
    expect(run.effects.kill).not.toHaveBeenCalled();
    expect(run.phase()).toBe('finishing');
  });

  it('stops a run that takes too long, and keeps that as the reason when a cancel follows', () => {
    const run = at('running');
    run.clock.increment(LIMIT - 1);
    expect(run.phase()).toBe('running');
    run.clock.increment(1);
    expect(run.phase()).toBe('stopping');
    expect(run.context().stopReason).toBe('timeout');
    expect(run.effects.announceStop).toHaveBeenCalledWith({ id: 'run-1', reason: 'timeout' });
    run.send({ type: 'CANCEL' });
    expect(run.context().stopReason).toBe('timeout');
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
  });

  it('has no time limit while the run has no agent running', () => {
    for (const phase of ['waiting', 'starting', 'finishing'] as const) {
      const run = at(phase);
      run.clock.increment(LIMIT * 2);
      expect(run.phase()).toBe(phase);
      expect(run.context().stopReason).toBeNull();
    }
  });
});

describe('a run that cannot start', () => {
  it('ends as failed with the reason, from whichever phase it failed in', () => {
    const preparing = life();
    preparing.send({ type: 'FAILED', error: 'The worktree could not be created: no space' });
    expect(preparing.phase()).toBe('finishing');
    expect(preparing.context().unstarted).toEqual({ status: 'failed', endReason: 'spawn-failed', error: 'The worktree could not be created: no space' });

    const starting = at('starting');
    starting.send({ type: 'FAILED', error: 'The run’s worktree is missing.' });
    expect(starting.phase()).toBe('finishing');
    expect(starting.context().unstarted).toMatchObject({ status: 'failed', endReason: 'spawn-failed' });
    expect(starting.effects.finish).toHaveBeenCalledTimes(1);

    const waiting = at('waiting');
    waiting.send({ type: 'FAILED', error: 'Sakuban stopped before this run started.', endReason: 'interrupted' });
    expect(waiting.context().unstarted).toMatchObject({ status: 'failed', endReason: 'interrupted' });
  });

  it('is not failed by a late report once the agent is running', () => {
    const run = at('running');
    run.send({ type: 'FAILED', error: 'too late' });
    expect(run.phase()).toBe('running');
    expect(run.context().unstarted).toBeNull();
  });
});

describe('what the engine asks about a run', () => {
  it('counts a run against the limit from the slot it is given until it is finalised', async () => {
    const run = life();
    const holds = () => holdsSlot(run.actor.getSnapshot());
    const followed = () => isFollowed(run.actor.getSnapshot());
    expect([holds(), followed()]).toEqual([false, false]); // preparing
    run.send({ type: 'READY' });
    expect([holds(), followed()]).toEqual([false, false]); // waiting
    run.send({ type: 'LAUNCH' });
    expect([holds(), followed()]).toEqual([true, false]); // starting
    run.send({ type: 'STARTED' });
    expect([holds(), followed()]).toEqual([true, true]); // running
    run.send({ type: 'CANCEL' });
    expect([holds(), followed()]).toEqual([true, true]); // stopping
    run.send({ type: 'EXITED' });
    expect([holds(), followed()]).toEqual([true, false]); // finishing: its work is still being committed and measured
    await run.finished();
    expect([holds(), followed()]).toEqual([false, false]);
  });

  it('does not count a run that ended without starting', () => {
    const run = at('waiting');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('finishing');
    expect(holdsSlot(run.actor.getSnapshot())).toBe(false);
  });
});

describe('after a restart', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-11-17T09:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a run being stopped is still being stopped, for its reason, and is killed when the grace period ends', async () => {
    const run = at('stopping', onWallClock);
    vi.advanceTimersByTime(GRACE - 2000);
    const next = await restart(run, 1500);

    expect(next.phase()).toBe('stopping');
    expect(next.context().stopReason).toBe('cancelled');
    // Restoring repeats nothing: the agent was asked to stop once, by the last server.
    expect(next.effects.announceStop).not.toHaveBeenCalled();
    expect(next.effects.signalStop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(499);
    expect(next.effects.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(next.effects.kill).toHaveBeenCalledWith('run-1');
  });

  it('kills at once when the grace period ran out while no server was up', async () => {
    const run = at('stopping', onWallClock);
    const next = await restart(run, GRACE * 3);
    vi.advanceTimersByTime(0);
    expect(next.effects.kill).toHaveBeenCalledTimes(1);
  });

  it('a running agent is stopped when its time limit was due, not a whole limit after the restart', async () => {
    const run = at('running', onWallClock);
    vi.advanceTimersByTime(LIMIT - 10_000);
    const next = await restart(run, 9_000);
    expect(next.phase()).toBe('running');
    vi.advanceTimersByTime(999);
    expect(next.phase()).toBe('running');
    vi.advanceTimersByTime(1);
    expect(next.phase()).toBe('stopping');
    expect(next.context().stopReason).toBe('timeout');
  });

  it('a run being finalised is finalised again, as it was going to be', async () => {
    const run = at('running', onWallClock);
    run.send({ type: 'CANCEL' });
    run.send({ type: 'EXITED' });
    expect(run.effects.finish).toHaveBeenCalledTimes(1);
    const next = await restart(run, 0);
    expect(next.phase()).toBe('finishing');
    await vi.waitFor(() => expect(next.effects.finish).toHaveBeenCalledWith({ id: 'run-1', stopReason: 'cancelled', unstarted: null }));
    await next.finished();
    expect(next.phase()).toBe('ended');
  });
});

describe('what may be carried on after a restart', () => {
  const kept = (run: { actor: Actor<Machine> }) => JSON.parse(JSON.stringify(run.actor.getPersistedSnapshot()));
  const restore = (snapshot: unknown, id = 'run-1') => restoreLifecycle(fakes().machine, snapshot, id, quietClock);

  it('only the lifecycle of the run it belongs to, and only while that run has an agent', async () => {
    expect(await restore(kept(at('running')))).not.toBeNull();
    expect(await restore(kept(at('finishing')))).not.toBeNull();
    expect(await restore(kept(at('running')), 'run-2')).toBeNull();
    for (const phase of ['waiting', 'starting'] as const) expect(await restore(kept(at(phase)))).toBeNull();

    const unstarted = at('waiting');
    unstarted.send({ type: 'CANCEL' });
    expect(hasAgent(unstarted.actor.getSnapshot())).toBe(false);
    expect(await restore(kept(unstarted))).toBeNull();
    expect(canCarryOn(at('stopping').actor.getSnapshot(), 'run-1')).toBe(true);
  });

  it('nothing that does not fit this version of the machine', async () => {
    const good = kept(at('stopping'));
    expect(await restore(good)).not.toBeNull();
    expect(await restore(null)).toBeNull();
    expect(await restore(42)).toBeNull();
    expect(await restore({ ...good, value: 'paused' })).toBeNull();
    expect(await restore({ ...good, machine: { id: 'run', version: '0' } })).toBeNull();
    expect(await restore({ ...good, timers: [{ delay: 'soon' }] })).toBeNull();
  });
});
