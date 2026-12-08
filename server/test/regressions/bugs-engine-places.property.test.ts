import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import { emptyUsage, type Run, type RunIsolation } from '../../../src/core/types.ts';
import type { ServerContext } from '../../context.ts';
import { git, gitOk, type RepoPaths } from '../../git.ts';
import { createRunEngine, type PlaceOps, type RunEngine } from '../../runs/engine.ts';
import { placeName, type PlaceLaunch } from '../../runs/places.ts';
import { RunStore, newRunId } from '../../runs/store.ts';
import { finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace, FAKE_SBX } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 400 };

interface Calls {
  made: string[];
  prepared: string[];
  collected: string[];
  removed: string[];
  stopped: string[];
  exists: boolean;
}

function standInPlaces(calls: Calls, change: (places: Partial<PlaceOps>) => void = () => {}): Partial<PlaceOps> {
  const places: Partial<PlaceOps> = {
    async makePlace(_ctx: ServerContext, _repo: RepoPaths, run: Run): Promise<RunIsolation> {
      calls.made.push(run.id);
      return { mode: 'sandbox', sandbox: placeName(run.id) };
    },
    async preparePlace(_ctx, _repo, run): Promise<PlaceLaunch> {
      calls.prepared.push(run.id);
      return { isolation: { mode: 'sandbox' }, cwd: run.worktreePath!, env: {}, wrap: (argv) => argv, where: 'in a stand-in sandbox' };
    },
    async collectPlace(_ctx, _repo, run) {
      calls.collected.push(run.id);
      const wt = run.worktreePath!;
      await gitOk(wt, ['add', '-A']);
      const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
      if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
      return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
    },
    placeExists: async () => calls.exists,
    async removePlace(_ctx, isolation) {
      calls.removed.push(isolation.mode === 'sandbox' ? isolation.sandbox : isolation.volume);
    },
    async stopPlace(_ctx, isolation) {
      calls.stopped.push(isolation.mode === 'sandbox' ? isolation.sandbox : isolation.volume);
    },
  };
  change(places);
  return places;
}

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setUp(change: (places: Partial<PlaceOps>, calls: Calls) => void = () => {}): Promise<{ ws: TestWorkspace; engine: RunEngine; calls: Calls }> {
  cleanups.push(installFakeClaude());
  const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } }, sandbox: { sbx: FAKE_SBX } });
  cleanups.push(ws.cleanup);
  const calls: Calls = { made: [], prepared: [], collected: [], removed: [], stopped: [], exists: true };
  const engine = await createRunEngine(ws.ctx, { ...OPTIONS, places: standInPlaces(calls, (places) => change(places, calls)) });
  cleanups.push(() => engine.close());
  return { ws, engine, calls };
}

const start = (engine: RunEngine) => engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'ok' }] });
const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

function childRecord(parent: Run, id: string): Run {
  return {
    ...parent,
    id,
    parentRunId: parent.id,
    continuation: 'changes',
    status: 'queued',
    startedAt: null,
    finishedAt: null,
    endReason: null,
    outcome: null,
    usage: emptyUsage(),
    isolation: { mode: 'sandbox', sandbox: placeName(id) },
  };
}

describe('an isolated run’s place belongs to the server that owns its workspace (6e604ba)', () => {
  it('waits for a place still being made before it lets go of the workspace', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const releaseAfterTicks of [0, 1, 2, 3]) {
          let release = () => {};
          const made = new Promise<void>((resolve) => (release = resolve));
          const { engine, calls } = await setUp((places) => {
            places.makePlace = async (_ctx, _repo, run) => {
              calls.made.push(run.id);
              await made;
              return { mode: 'sandbox', sandbox: placeName(run.id) };
            };
          });
          const [run] = await start(engine);
          let closed = false;
          const closing = engine.close().then(() => {
            closed = true;
          });
          for (let i = 0; i < releaseAfterTicks; i++) await new Promise((resolve) => setTimeout(resolve, 20));
          expect(closed).toBe(false);
          release();
          await closing;
          expect(closed).toBe(true);
          expect(engine.get(run.id)?.status).toBe('queued');
          expect(calls.prepared).toEqual([]);
        }
      }),
      { numRuns: 1 }
    );
  }, 20_000);

  it('starts no agent in a place it readied after letting go of the workspace, and stops that place', async () => {
    let release = () => {};
    const readied = new Promise<void>((resolve) => (release = resolve));
    const { ws, engine, calls } = await setUp((places) => {
      places.preparePlace = async (_ctx, _repo, run) => {
        calls.prepared.push(run.id);
        await readied;
        return { isolation: { mode: 'sandbox' }, cwd: run.worktreePath!, env: {}, wrap: (argv) => argv, where: 'in a stand-in sandbox' };
      };
    });
    const [run] = await start(engine);
    await waitFor(() => calls.prepared.length === 1, 'the place to be readied');
    const closing = engine.close();
    release();
    await closing;
    expect(existsSync(join(ws.log, `${run.id}.args.json`))).toBe(false);
    expect(calls.stopped).toEqual([placeName(run.id)]);
    expect(engine.get(run.id)?.status).toBe('queued');
  }, 20_000);

  it('removes the place of a run that ended without starting, unless the run is a continuation', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        let release = () => {};
        const made = new Promise<void>((resolve) => (release = resolve));
        const cancelled = await setUp((places, setupCalls) => {
          places.makePlace = async (_ctx, _repo, run) => {
            setupCalls.made.push(run.id);
            await made;
            return { mode: 'sandbox', sandbox: placeName(run.id) };
          };
        });
        const [cancelledRun] = await start(cancelled.engine);
        await waitFor(() => cancelled.calls.made.includes(cancelledRun.id), 'the place to be begun');
        const cancelling = cancelled.engine.cancel(cancelledRun.id);
        release();
        const end = await cancelling;
        expect(end.status).toBe('cancelled');
        expect(cancelled.calls.removed).toContain(placeName(cancelledRun.id));

        const failed = await setUp((places) => {
          places.makePlace = async () => {
            throw new Error('the sandbox tool said no');
          };
        });
        const [failedRun] = await start(failed.engine);
        const broke = await done(failed.engine, failedRun.id);
        expect(broke.status).toBe('failed');
        expect(failed.calls.removed).toContain(placeName(failedRun.id));

        const queued = await setUp();
        const [parent] = await start(queued.engine);
        await waitFor(() => finished(queued.engine.get(parent.id)), 'the parent to end');
        await queued.engine.close();
        const records: Array<{ record: Run; continuation: boolean }> = [];
        for (const continuation of [false, true]) {
          const id = newRunId();
          const base: Run = continuation
            ? childRecord(parent, id)
            : {
                ...parent,
                id,
                parentRunId: null,
                continuation: null,
                branch: `sakuban/goals-${id}`,
                worktreePath: join(queued.ws.ctx.worktreeDir, id),
              };
          const record: Run = {
            ...base,
            status: 'queued',
            startedAt: null,
            finishedAt: null,
            endReason: null,
            outcome: null,
            isolation: { mode: 'sandbox', sandbox: placeName(id) },
          };
          new RunStore(join(queued.ws.root, '.sakuban/runs'), { worktreeDir: queued.ws.ctx.worktreeDir, stateDir: queued.ws.ctx.stateDir }).save(record);
          records.push({ record, continuation });
        }
        const fresh = await createRunEngine(queued.ws.newContext(), { ...OPTIONS, places: standInPlaces(queued.calls) });
        cleanups.push(() => fresh.close());
        for (const { record, continuation } of records) {
          const ended = await waitFor(() => finished(fresh.get(record.id)), 'the queued record to be settled');
          expect(ended.endReason).toBe('interrupted');
          if (continuation) expect(queued.calls.removed).not.toContain(placeName(record.id));
          else expect(queued.calls.removed).toContain(placeName(record.id));
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('fails the run as work not brought out when the work cannot come out, and keeps its place', async () => {
    const scenarios = ['ok', 'fail'];
    const reasons = ['the daemon said no', 'the volume has been removed', 'the sandbox was busy'];
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scenario of scenarios) {
          for (const reason of reasons) {
            const { engine, calls } = await setUp((places) => {
              places.collectPlace = async () => {
                throw new Error(reason);
              };
            });
            const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: scenario }] });
            const end = await done(engine, run.id);
            expect(end.status).toBe('failed');
            expect(end.endReason).toBe('bring-out-failed');
            expect(end.error).toContain(reason);
            expect(end.outcome).toBeNull();
            expect(calls.removed).toEqual([]);
            await engine.close();
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);

  it('keeps the run, its worktree and its place when the place cannot be confirmed removed', async () => {
    const ops = ['delete the run', 'remove its worktree'];
    const reasons = ['the sandbox is still there', 'the Docker daemon did not answer'];
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const op of ops) {
          for (const reason of reasons) {
            const { engine } = await setUp((places) => {
              places.removePlace = async () => {
                throw new Error(reason);
              };
            });
            const [run] = await start(engine);
            const end = await done(engine, run.id);
            expect(end.status).toBe('succeeded');
            const attempt = op === 'delete the run' ? engine.deleteRun(run.id) : engine.removeWorktree(run.id);
            await expect(attempt).rejects.toThrow(reason);
            const kept = engine.get(run.id);
            expect(kept).toBeDefined();
            expect(kept!.worktreeRemoved).toBe(false);
            expect(existsSync(kept!.worktreePath!)).toBe(true);
            await engine.close();
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});
