// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { createActor, fromCallback } from 'xstate';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run } from '../../../src/core/types.ts';
import { quietClock, runLifecycle, type LifecycleEvent } from '../../runs/lifecycle.ts';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 40, killGraceMs: 400 };

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()!();
    } catch {}
  }
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace): Promise<RunEngine> {
  const engine = await createRunEngine(ws.ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

const start = (engine: RunEngine, ...scenarios: string[]): Promise<Run[]> =>
  engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: scenarios.map((model) => ({ agentId: 'fake', model })) });

const agentStarted = (ws: TestWorkspace, run: Run) => existsSync(join(ws.log, `${run.id}.stdin.txt`));

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const eventGenerator = (): fc.Arbitrary<LifecycleEvent[]> =>
  fc.array(
    fc.oneof(
      fc.constant({ type: 'READY' } as const),
      fc.constant({ type: 'LAUNCH' } as const),
      fc.constant({ type: 'STARTED' } as const),
      fc.record({ type: fc.constant('FAILED' as const), error: fc.string() }),
      fc.constant({ type: 'CANCEL' } as const),
      fc.constant({ type: 'TIMEOUT' } as const),
      fc.constant({ type: 'EXITED' } as const),
      fc.record({ type: fc.constant('FINISHED' as const), check: fc.boolean() }),
      fc.record({ type: fc.constant('SCRIPT_DONE' as const), passed: fc.boolean(), error: fc.constant(null) })
    ),
    { minLength: 1, maxLength: 10 }
  );

describe('a run’s lifecycle under any order of events', () => {
  it('never starts or sets up before it is ready, follows STARTED, and ends once and for good', async () => {
    await fc.assert(
      fc.asyncProperty(eventGenerator(), async (events) => {
        let launched = 0;
        let finishes = 0;
        let startedSaid = false;
        let launchSent = false;
        const provided = runLifecycle.provide({
          actors: {
            setUp: fromCallback(() => {}),
            check: fromCallback(() => {}),
          },
          actions: {
            launch: () => {
              launched += 1;
            },
            finish: () => {
              finishes += 1;
            },
          },
        });
        const actor = createActor(provided, {
          input: { id: 'run-1', from: 'preparing', killGraceMs: 10_000_000, setup: true },
          clock: quietClock,
        }).start();
        let readied = false;
        let bad = false;
        for (const event of events) {
          if (event.type === 'READY') readied = true;
          if (event.type === 'LAUNCH') launchSent = true;
          if (event.type === 'STARTED') startedSaid = true;
          actor.send(event);
          const snapshot = actor.getSnapshot();
          const beforeStart = snapshot.matches('settingUp') || snapshot.matches('starting');
          if (beforeStart && !(readied && launchSent)) bad = true;
          if (snapshot.matches('running') && !startedSaid) bad = true;
          if (finishes > 1) bad = true;
          if (snapshot.matches('ended')) {
            const ended = snapshot.value;
            const finishedAt = finishes;
            actor.send({ type: 'CANCEL' });
            actor.send({ type: 'EXITED' });
            actor.send({ type: 'FINISHED' });
            const after = actor.getSnapshot();
            if (!after.matches('ended') || finishes !== finishedAt || after.value !== ended) bad = true;
            break;
          }
        }
        actor.stop();
        return !bad;
      }),
      { numRuns: 40 }
    );
  });
});

describe('a run that ends', () => {
  it('records its ending once, and later events change nothing', async () => {
    const finishes: number[] = [];
    const provided = runLifecycle.provide({
      actors: { setUp: fromCallback(() => {}), check: fromCallback(() => {}) },
      actions: { finish: () => finishes.push(1) },
    });
    const actor = createActor(provided, {
      input: { id: 'run-2', from: 'preparing', killGraceMs: 10_000_000, setup: true },
      clock: quietClock,
    }).start();
    for (const event of [
      { type: 'READY' },
      { type: 'LAUNCH' },
      { type: 'SCRIPT_DONE', passed: true, error: null },
      { type: 'STARTED' },
      { type: 'EXITED' },
      { type: 'FINISHED', check: false },
    ] as LifecycleEvent[]) {
      actor.send(event);
    }
    expect(actor.getSnapshot().matches('ended')).toBe(true);
    expect(finishes).toHaveLength(1);
    const ended = actor.getSnapshot().value;
    for (const event of [{ type: 'CANCEL' }, { type: 'EXITED' }, { type: 'FINISHED' }, { type: 'FAILED', error: 'late' }] as LifecycleEvent[]) {
      actor.send(event);
    }
    expect(actor.getSnapshot().value).toBe(ended);
    expect(finishes).toHaveLength(1);
    actor.stop();
  });
});

describe('the run engine', () => {
  it('never lets more runs in flight than the limit, and starts the next as soon as one is let go', async () => {
    const ws = setup({ maxParallelRuns: 2 });
    const engine = await engineOf(ws);
    const runs = await start(engine, 'sleep', 'sleep', 'sleep');
    cleanups.push(async () => {
      for (const run of runs) await engine.cancel(run.id).catch(() => undefined);
    });

    await waitFor(() => runs.filter((run) => agentStarted(ws, run)).length === 2, 'two agents to start');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(runs.filter((run) => agentStarted(ws, run))).toHaveLength(2);
    expect(runs.filter((run) => engine.get(run.id).status === 'queued')).toHaveLength(1);

    const running = runs.find((run) => agentStarted(ws, run))!;
    await engine.cancel(running.id);
    expect(engine.get(running.id).status).toBe('cancelled');
    await waitFor(() => runs.filter((run) => agentStarted(ws, run)).length === 3, 'the third agent to start');
    const runningNow = engine.list().filter((run) => run.status === 'running');
    expect(runningNow).toHaveLength(2);
    expect(engine.list().filter((run) => run.status === 'cancelled')).toHaveLength(1);
  });

  it('lets go of the workspace only once the setup command it started is gone', async () => {
    const script = [
      "const fs=require('fs');",
      "fs.writeFileSync('setup.pid', String(process.pid));",
      "require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "setInterval(() => {}, 1000);",
    ].join('');
    const ws = setup({ scripts: { setup: [process.execPath, '-e', script] } });
    const engine = await engineOf(ws);
    const [run] = await start(engine, 'ok');
    const worktree = run.worktreePath!;
    await waitFor(() => existsSync(join(worktree, 'setup.pid')), 'the setup command to start');
    const pid = Number(readFileSync(join(worktree, 'setup.pid'), 'utf8'));
    expect(groupAlive(pid)).toBe(true);

    await engine.close();
    expect(groupAlive(pid)).toBe(false);

    const second = await createRunEngine(ws.newContext(), OPTIONS);
    cleanups.push(() => second.close());
    expect((await second.availability()).available).toBe(true);
  });
});
