// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { SimulatedClock, createActor, fromCallback } from 'xstate';
import { holdsSlot, isFollowed, runLifecycle, type LifecycleEvent, type LifecycleInput, type ScriptCommand, type ScriptInput } from '../runs/lifecycle.ts';

const GRACE = 5000;

/** A run's lifecycle with every effect replaced by a spy and time under the test's control. */
function life(from: LifecycleInput['from'] = 'preparing') {
  const effects = { launch: vi.fn(), announceStop: vi.fn(), signalStop: vi.fn(), kill: vi.fn(), finish: vi.fn() };
  const clock = new SimulatedClock();
  const actor = createActor(runLifecycle.provide({ actions: effects }), { input: { id: 'run-1', from, killGraceMs: GRACE }, clock });
  actor.start();
  // The phase by its top-level name; a run with a cancel pending has a substate of its own, tested below.
  const phase = () => {
    const value = actor.getSnapshot().value;
    return typeof value === 'string' ? value : Object.keys(value)[0];
  };
  const context = () => actor.getSnapshot().context;
  return { actor, effects, clock, phase, context, send: actor.send.bind(actor) };
}

/** Walks a new run to the phase a test starts from. */
function at(phase: 'waiting' | 'starting' | 'running' | 'stopping' | 'finishing') {
  const run = life();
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

describe('a run’s lifecycle', () => {
  it('goes from a new record to a finished one, doing each thing once', () => {
    const run = life();
    expect(run.phase()).toBe('preparing');
    run.send({ type: 'READY' });
    expect(run.phase()).toBe('waiting');
    expect(run.effects.launch).not.toHaveBeenCalled();
    run.send({ type: 'LAUNCH' });
    expect(run.phase()).toBe('starting');
    run.send({ type: 'STARTED' });
    expect(run.phase()).toBe('running');
    run.send({ type: 'EXITED' });
    expect(run.phase()).toBe('finishing');
    run.send({ type: 'FINISHED' });
    expect(run.phase()).toBe('ended');
    expect(run.actor.getSnapshot().status).toBe('done');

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
    expect(run.actor.getSnapshot().value).toEqual({ starting: 'launching' });
    run.send({ type: 'CANCEL' });
    expect(run.actor.getSnapshot().value).toEqual({ starting: 'cancelling' });
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    run.send({ type: 'STARTED' });
    expect(run.phase()).toBe('stopping');
    expect(run.context().stopReason).toBe('cancelled');
    expect(run.effects.announceStop).toHaveBeenCalledTimes(1);
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
  });

  it('a run that fails while its cancel is waiting still ends as failed', () => {
    const starting = at('starting');
    starting.send({ type: 'CANCEL' });
    starting.send({ type: 'FAILED', error: 'The agent could not be started.' });
    expect(starting.phase()).toBe('finishing');
    expect(starting.context().unstarted).toMatchObject({ status: 'failed', endReason: 'spawn-failed' });

    const preparing = life();
    preparing.send({ type: 'CANCEL' });
    expect(preparing.actor.getSnapshot().value).toEqual({ preparing: 'cancelling' });
    preparing.send({ type: 'FAILED', error: 'The worktree could not be created.' });
    expect(preparing.phase()).toBe('finishing');
    expect(preparing.context().unstarted).toMatchObject({ status: 'failed', endReason: 'spawn-failed' });
  });

  it('a running agent asks it to stop once, however often it is asked', () => {
    const run = at('running');
    run.send({ type: 'CANCEL' });
    run.send({ type: 'CANCEL' });
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('stopping');
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
    expect(run.effects.announceStop).toHaveBeenCalledTimes(1);
    run.send({ type: 'EXITED' });
    expect(run.phase()).toBe('finishing');
    expect(run.context()).toMatchObject({ stopReason: 'cancelled', unstarted: null });
  });

  it('does not turn a run that finished by itself into a cancelled one', () => {
    const run = at('finishing');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('finishing');
    expect(run.context().stopReason).toBeNull();
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    run.send({ type: 'FINISHED' });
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
    run.send({ type: 'TIMEOUT' });
    expect(run.phase()).toBe('stopping');
    expect(run.context().stopReason).toBe('timeout');
    run.send({ type: 'CANCEL' });
    run.send({ type: 'TIMEOUT' });
    expect(run.context().stopReason).toBe('timeout');
    expect(run.effects.signalStop).toHaveBeenCalledTimes(1);
  });

  it('ignores a timeout for a run that has no agent running', () => {
    for (const phase of ['waiting', 'starting', 'finishing'] as const) {
      const run = at(phase);
      run.send({ type: 'TIMEOUT' });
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
  it('counts a run against the limit from the slot it is given until it is finalised', () => {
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
    run.send({ type: 'FINISHED' });
    expect([holds(), followed()]).toEqual([false, false]);
  });

  it('does not count a run that ended without starting', () => {
    const run = at('waiting');
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toBe('finishing');
    expect(holdsSlot(run.actor.getSnapshot())).toBe(false);
  });
});

/**
 * A lifecycle whose setup and check commands are stand-ins: each records what it was told and
 * when it was stopped, and the test says when the command has ended.
 */
function scripted(setup = true) {
  const effects = { launch: vi.fn(), announceStop: vi.fn(), signalStop: vi.fn(), kill: vi.fn(), finish: vi.fn() };
  const told: Record<'setUp' | 'check', string[]> = { setUp: [], check: [] };
  const stopped: Record<'setUp' | 'check', number> = { setUp: 0, check: 0 };
  let done: ((event: { passed: boolean; error: string | null }) => void) | null = null;
  const fake = (name: 'setUp' | 'check') =>
    fromCallback<ScriptCommand, ScriptInput, LifecycleEvent>(({ sendBack, receive }) => {
      done = (result) => sendBack({ type: 'SCRIPT_DONE', ...result });
      receive((command) => told[name].push(command.type));
      return () => {
        stopped[name]++;
      };
    });
  const machine = runLifecycle.provide({ actions: effects, actors: { setUp: fake('setUp'), check: fake('check') } });
  const actor = createActor(machine, { input: { id: 'run-1', from: 'preparing', killGraceMs: GRACE, setup }, clock: new SimulatedClock() });
  actor.start();
  return {
    actor,
    effects,
    told,
    stopped,
    send: actor.send.bind(actor),
    phase: () => actor.getSnapshot().value,
    context: () => actor.getSnapshot().context,
    holds: () => holdsSlot(actor.getSnapshot()),
    /** The command running now has ended this way. */
    end: (passed: boolean, error: string | null = null) => done!({ passed, error }),
  };
}

describe('the setup command', () => {
  it('runs once the run has a slot, holding it, and the agent starts only after it passed', () => {
    const run = scripted();
    run.send({ type: 'READY' });
    expect(run.holds()).toBe(false);
    run.send({ type: 'LAUNCH' });
    expect(run.phase()).toEqual({ settingUp: 'running' });
    expect(run.holds()).toBe(true);
    expect(run.effects.launch).not.toHaveBeenCalled();
    run.send({ type: 'LAUNCH' }); // a second slot changes nothing
    run.end(true);
    expect(run.phase()).toEqual({ starting: 'launching' });
    expect(run.effects.launch).toHaveBeenCalledTimes(1);
    expect(run.stopped.setUp).toBe(1); // its actor is done with once the state is left
  });

  it('is skipped when the run has none, as for a continuation', () => {
    const run = scripted(false);
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    expect(run.phase()).toEqual({ starting: 'launching' });
  });

  it('that fails ends the run as setup failed, without starting the agent or holding a slot', () => {
    const run = scripted();
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    run.end(false, 'Exited with code 1');
    expect(run.phase()).toBe('finishing');
    expect(run.effects.launch).not.toHaveBeenCalled();
    expect(run.context().unstarted).toEqual({ status: 'failed', endReason: 'setup-failed', error: 'Exited with code 1' });
    expect(run.holds()).toBe(false);
  });

  it('is stopped by a cancel, and the run ends only once the command is gone', () => {
    const run = scripted();
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    run.send({ type: 'CANCEL' });
    run.send({ type: 'CANCEL' });
    expect(run.phase()).toEqual({ settingUp: 'stopping' });
    expect(run.told.setUp).toEqual(['STOP']);
    expect(run.effects.finish).not.toHaveBeenCalled();
    // It finished anyway before the stop reached it: still cancelled, the agent never starts.
    run.end(true);
    expect(run.phase()).toBe('finishing');
    expect(run.context().unstarted).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    expect(run.effects.launch).not.toHaveBeenCalled();
  });

  it('is stopped when the server stops following the run', () => {
    const run = scripted();
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    run.actor.stop();
    expect(run.stopped.setUp).toBe(1);
  });
});

describe('the check command', () => {
  /** A run whose agent exited and whose record is written. */
  function finished(check: boolean) {
    const run = scripted(false);
    run.send({ type: 'READY' });
    run.send({ type: 'LAUNCH' });
    run.send({ type: 'STARTED' });
    run.send({ type: 'EXITED' });
    run.send({ type: 'FINISHED', check });
    return run;
  }

  it('runs after the run is recorded when asked, holding the slot until its result is in', () => {
    const run = finished(true);
    expect(run.phase()).toEqual({ checking: 'running' });
    expect(run.holds()).toBe(true);
    run.end(false, null);
    expect(run.phase()).toBe('ended');
    expect(run.holds()).toBe(false);
  });

  it('does not run when not asked', () => {
    expect(finished(false).phase()).toBe('ended');
  });

  it('is stopped by a cancel, which does not change how the run ended', () => {
    const run = finished(true);
    run.send({ type: 'CANCEL' });
    run.send({ type: 'TIMEOUT' });
    expect(run.phase()).toEqual({ checking: 'stopping' });
    expect(run.told.check).toEqual(['STOP']);
    expect(run.context()).toMatchObject({ stopReason: null, unstarted: null });
    expect(run.effects.signalStop).not.toHaveBeenCalled();
    run.end(false, 'Stopped');
    expect(run.phase()).toBe('ended');
  });

  it('is stopped when the server stops following the run', () => {
    const run = finished(true);
    run.actor.stop();
    expect(run.stopped.check).toBe(1);
  });
});
