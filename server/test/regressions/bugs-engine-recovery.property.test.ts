// @vitest-environment node
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { RunStore } from '../../runs/store.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 40, killGraceMs: 500 };

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function engineOf(ws: TestWorkspace, ctx = ws.ctx): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

describe('a server waits for its places, and stranded work can come out again (7d596ca)', () => {
  it('picks up a queued record that has a process record as running, with the time that record gives', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const first = await engineOf(ws);
    const [run] = await first.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
    await waitFor(() => finished(first.store.get(run.id)), 'the run to end');
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    cleanups.push(() => {
      try {
        process.kill(sleeper.pid!, 'SIGKILL');
      } catch {}
    });
    first.store.save({ ...first.store.get(run.id)!, status: 'queued', startedAt: null, finishedAt: null, endReason: null, outcome: null });
    await first.close();
    await fc.assert(
      fc.asyncProperty(fc.date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2026-11-01T00:00:00Z') }), async (spawned) => {
        const spawnedAt = spawned.toISOString();
        first.store.writeProc(run.id, { pid: sleeper.pid!, startTime: null, spawnedAt, stdoutOffset: 0, stderrOffset: 0 });
        const second = await createRunEngine(ws.newContext(), { ...OPTIONS, pollMs: 20 });
        cleanups.push(() => second.close());
        const followed = await waitFor(
          () => {
            const found = second.store.get(run.id);
            return found?.status === 'running' && found.startedAt ? found : undefined;
          },
          'the run to be followed again',
          5000
        );
        expect(followed.startedAt).toBe(spawnedAt);
        await second.close();
        const store = new RunStore(join(ws.root, '.sakuban/runs'), { worktreeDir: ws.ctx.worktreeDir, stateDir: ws.ctx.stateDir });
        store.load();
        store.save({ ...store.get(run.id)!, status: 'queued', startedAt: null, finishedAt: null, endReason: null, outcome: null });
      }),
      { numRuns: 3 }
    );
  }, 20_000);
});
