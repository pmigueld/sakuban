// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types.ts';
import { createRunEngine, processAlive, type RunEngine } from '../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

const OPTIONS = { pollMs: 40, killGraceMs: 800 };

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) {
    try {
      cleanup();
    } catch {
      // Best effort.
    }
  }
  cleanups = [];
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace, ctx = ws.ctx): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

const start = (engine: RunEngine, ...scenarios: string[]): Promise<Run[]> =>
  engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: scenarios.map((model) => ({ agentId: 'fake', model })) });

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

/** Kills a run's process group if a test left it running. */
function killLater(engine: RunEngine, id: string) {
  cleanups.push(() => {
    const proc = engine.store.readProc(id);
    if (proc) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
        // Gone.
      }
    }
  });
}

describe('a run in flight', () => {
  it('cancelled and deleted while its worktree is being made leaves nothing behind', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const starting = start(engine, 'ok');
    // The record is written before git is asked for the worktree, so the cancel lands while that is under way.
    const id = (await waitFor(() => engine.list()[0], 'the run to be recorded')).id;
    const cancelled = await engine.cancel(id);
    expect(cancelled).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    // A run cannot end, and so cannot be deleted, while git is still making its worktree. So the
    // delete that follows at once finds the worktree and the branch, and takes them with it.
    await engine.deleteRun(id);
    const runs = await starting;

    expect(runs.map((r) => r?.id)).toEqual([id]);
    expect(existsSync(join(ws.log, `${id}.stdin.txt`))).toBe(false); // the agent was never started
    expect(existsSync(runs[0].worktreePath!)).toBe(false);
    expect(ws.git('branch', '--list', 'sakuban/*')).toBe('');
    expect(ws.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(engine.list()).toEqual([]);
    // Nothing is written for a run after it has been deleted.
    await new Promise((r) => setTimeout(r, 150));
    expect(readdirSync(join(ws.root, '.sakuban/runs')).filter((name) => name.startsWith(id))).toEqual([]);
  });

  it('cancelled while its agent is being started is stopped as soon as there is a process', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const [run] = await start(engine, 'sleep');
    killLater(engine, run.id);
    // Still `queued`: the agent is being started but has not been spawned yet.
    expect(engine.store.get(run.id)!.status).toBe('queued');
    const after = await engine.cancel(run.id);
    expect(after).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    const proc = engine.store.readProc(run.id);
    expect(proc).toBeNull();
    expect(engine.events(run.id).map((e) => e.text)).toContain('Cancelling');
  });

  it('answers a second cancel with the same ending instead of stopping the run twice', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const [run] = await start(engine, 'sleep');
    killLater(engine, run.id);
    await waitFor(() => existsSync(join(run.worktreePath!, 'partial.txt')), 'the agent to write');
    const [a, b] = await Promise.all([engine.cancel(run.id), engine.cancel(run.id)]);
    expect([a.status, b.status]).toEqual(['cancelled', 'cancelled']);
    expect(engine.events(run.id).filter((e) => e.text === 'Cancelling')).toHaveLength(1);
    // Cancelling a run that is over changes nothing.
    expect(await engine.cancel(run.id)).toMatchObject({ status: 'cancelled' });
  });

  it('keeps following the other runs while one is being finalised, and frees its slot only afterwards', async () => {
    const ws = setup({ maxParallelRuns: 2 });
    const engine = await engineOf(ws);
    const [quick, slow, third] = await start(engine, 'ok', 'sleep-short', 'ok');
    const ends = await Promise.all([quick, slow, third].map((r) => done(engine, r.id)));
    expect(ends.map((r) => r.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    // The third waited for a slot: it started only once the first had been finalised.
    expect(Date.parse(ends[2].startedAt!)).toBeGreaterThanOrEqual(Date.parse(ends[0].finishedAt!));
    expect(ends.every((r) => r.outcome!.files.length > 0)).toBe(true);
  });
});

describe('taking over from a server that is gone', () => {
  it('makes a request that arrives meanwhile wait until the runs have been picked up', async () => {
    const ws = setup({ maxParallelRuns: 2 });
    const first = await engineOf(ws);
    const [dead, alive] = await start(first, 'sleep', 'sleep');
    killLater(first, dead.id);
    killLater(first, alive.id);
    await waitFor(() => [dead, alive].every((r) => first.store.get(r.id)!.status === 'running' && existsSync(join(r.worktreePath!, 'partial.txt'))), 'both agents to start');

    // A second server on the same workspace: it does not manage the runs while the first one is up.
    const second = await engineOf(ws, ws.newContext());
    expect(second.isOwner).toBe(false);

    first.close();
    const deadPid = first.store.readProc(dead.id)!.pid;
    process.kill(-deadPid, 'SIGKILL');
    await waitFor(() => !processAlive(deadPid, null), 'the first agent to die');

    // Both arrive at once. The second server takes over on the first request; picking up the run
    // that died takes a while, and the cancel must not act before the other run is followed again.
    const [availability, cancelled] = await Promise.all([second.availability(), second.cancel(alive.id)]);
    expect(availability.available).toBe(true);
    expect(cancelled).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    expect(second.store.get(dead.id)).toMatchObject({ status: 'failed', endReason: 'interrupted' });
  });
});
