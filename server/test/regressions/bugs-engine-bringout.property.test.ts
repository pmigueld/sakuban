import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import type { Run, RunIsolation } from '../../../src/core/types.ts';
import type { ServerContext } from '../../context.ts';
import { git, gitOk, type RepoPaths } from '../../git.ts';
import { createRunEngine, type PlaceOps, type RunEngine } from '../../runs/engine.ts';
import { placeName, type PlaceLaunch } from '../../runs/places.ts';
import { RunStore, newRunId } from '../../runs/store.ts';
import { INTRO, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace, FAKE_SBX } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 400 };

interface Calls {
  prepared: string[];
  collected: string[];
  removed: string[];
  exists: boolean;
}

function standInPlaces(calls: Calls, change: (places: Partial<PlaceOps>) => void = () => {}): Partial<PlaceOps> {
  const places: Partial<PlaceOps> = {
    async makePlace(_ctx: ServerContext, _repo: RepoPaths, run: Run): Promise<RunIsolation> {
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
    async stopPlace() {},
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
  const calls: Calls = { prepared: [], collected: [], removed: [], exists: true };
  const engine = await createRunEngine(ws.ctx, { ...OPTIONS, places: standInPlaces(calls, (places) => change(places, calls)) });
  cleanups.push(() => engine.close());
  return { ws, engine, calls };
}

const start = (engine: RunEngine, model: string) =>
  engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model }] });
const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

function failingThenWorking(calls: Calls, failures: number, reason: string) {
  let attempts = 0;
  return async (_ctx: ServerContext, _repo: RepoPaths, run: Run) => {
    attempts++;
    calls.collected.push(run.id);
    if (attempts <= failures) throw new Error(reason);
    const wt = run.worktreePath!;
    await gitOk(wt, ['add', '-A']);
    const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
    if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
    return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
  };
}

const ENDINGS = {
  ok: { status: 'succeeded', endReason: 'completed' },
  limit: { status: 'failed', endReason: 'usage-limit' },
} as const;

describe('a server waits for its places, and stranded work can come out again (7d596ca)', () => {
  it('waits for a launch still being readied, and for work still being collected, before letting go', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const stage of ['readied', 'collected']) {
          let release = () => {};
          const blocked = new Promise<void>((resolve) => (release = resolve));
          const { engine, calls } = await setUp((places) => {
            if (stage === 'readied') {
              places.preparePlace = async (_ctx, _repo, run) => {
                calls.prepared.push(run.id);
                await blocked;
                return { isolation: { mode: 'sandbox' }, cwd: run.worktreePath!, env: {}, wrap: (argv) => argv, where: 'in a stand-in sandbox' };
              };
            } else {
              places.collectPlace = async (_ctx, _repo, run) => {
                calls.collected.push(run.id);
                await blocked;
                const wt = run.worktreePath!;
                await gitOk(wt, ['add', '-A']);
                const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
                if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
                return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
              };
            }
          });
          const [run] = await start(engine, 'ok');
          if (stage === 'readied') await waitFor(() => calls.prepared.length >= 1, 'the place to be readied');
          else await waitFor(() => calls.collected.length >= 1, 'the work to be collected');
          let closed = false;
          const closing = engine.close().then(() => {
            closed = true;
          });
          await new Promise((resolve) => setTimeout(resolve, 80));
          expect(closed).toBe(false);
          release();
          await closing;
          expect(closed).toBe(true);
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);

  it('says a failed final stop after the work came out without failing the run', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const warning of ['the sandbox could not be stopped: it is still there', 'the stop timed out']) {
          const { engine } = await setUp((places) => {
            places.collectPlace = async (_ctx, _repo, run) => {
              const wt = run.worktreePath!;
              await gitOk(wt, ['add', '-A']);
              const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
              if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
              return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed, warning: `The sandbox could not be stopped after its work was read: ${warning}` };
            };
          });
          const [run] = await start(engine, 'ok');
          const end = await done(engine, run.id);
          expect(end.status).toBe('succeeded');
          expect(end.endReason).toBe('completed');
          expect(engine.events(run.id).some((event) => event.text.includes(warning))).toBe(true);
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);

  it('brings stranded work out again and puts back the ending its agent’s work had', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scenario of ['ok', 'limit'] as const) {
          for (const failures of [1, 2]) {
            const { engine, calls } = await setUp((places, calls) => {
              places.collectPlace = failingThenWorking(calls, failures, 'the daemon said no');
            });
            const [run] = await start(engine, scenario);
            const stranded = await done(engine, run.id);
            expect(stranded.status).toBe('failed');
            expect(stranded.endReason).toBe('bring-out-failed');
            expect(stranded.agentEnding).toMatchObject(ENDINGS[scenario]);
            let restored = stranded;
            for (let attempt = 0; attempt < failures; attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 80));
              restored = await engine.bringOutAgain(run.id);
              if (attempt < failures - 1) {
                expect(restored.endReason).toBe('bring-out-failed');
                expect(restored.agentEnding).toMatchObject(ENDINGS[scenario]);
              }
            }
            expect(restored).toMatchObject(ENDINGS[scenario]);
            expect(restored.agentEnding).toBeNull();
            expect(restored.outcome).not.toBeNull();
            expect(engine.events(run.id).some((event) => event.text.startsWith('The run’s own ending is back'))).toBe(true);
            await engine.close();
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('brings a stranded parent’s ending back when its continuation collects the shared place', async () => {
    let edits = 0;
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scenario of ['ok', 'limit'] as const) {
          const { ws, engine, calls } = await setUp((places, calls) => {
            places.collectPlace = failingThenWorking(calls, 1, 'the daemon said no');
          });
          const [parent] = await start(engine, scenario);
          const stranded = await done(engine, parent.id);
          expect(stranded.endReason).toBe('bring-out-failed');
          edits++;
          ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', `Build a feature, revision ${edits}.`));
          const child = await engine.cont(parent.id);
          await done(engine, child.id);
          const settled = engine.get(parent.id)!;
          expect(settled).toMatchObject(ENDINGS[scenario]);
          expect(settled.agentEnding).toBeNull();
          expect(settled.outcome).not.toBeNull();
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('refuses to bring the work out while a continuation that started holds the place, and allows it when none did', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const childStarted of [false, true]) {
          const { ws, engine, calls } = await setUp((places, calls) => {
            places.collectPlace = failingThenWorking(calls, 1, 'the daemon said no');
          });
          const [parent] = await start(engine, 'ok');
          await done(engine, parent.id);
          const id = newRunId();
          const child: Run = {
            ...engine.get(parent.id)!,
            id,
            parentRunId: parent.id,
            continuation: 'changes',
            status: childStarted ? 'succeeded' : 'failed',
            endReason: childStarted ? 'completed' : 'interrupted',
            startedAt: childStarted ? new Date().toISOString() : null,
            finishedAt: childStarted ? new Date().toISOString() : null,
            isolation: { mode: 'sandbox', sandbox: placeName(id) },
          };
          new RunStore(join(ws.root, '.sakuban/runs'), { worktreeDir: ws.ctx.worktreeDir, stateDir: ws.ctx.stateDir }).save(child);
          engine.store.save(child);
          if (childStarted) {
            await expect(engine.bringOutAgain(parent.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/holds its place/) });
            await engine.close();
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, 80));
          const restored = await engine.bringOutAgain(parent.id);
          expect(restored.status).toBe('succeeded');
          expect(restored.agentEnding).toBeNull();
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('forgets a place once its removal is confirmed, whether the worktree goes or only the run does', async () => {
    const { engine, calls } = await setUp();
    const [byWorktree] = await start(engine, 'ok');
    await done(engine, byWorktree.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const kept = await engine.removeWorktree(byWorktree.id);
    expect(kept.isolation).toBeNull();
    expect(calls.removed).toEqual([placeName(byWorktree.id)]);

    const [byRun] = await start(engine, 'ok');
    await done(engine, byRun.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await engine.deleteRun(byRun.id);
    expect(engine.store.get(byRun.id)).toBeUndefined();
    expect(calls.removed).toEqual([placeName(byWorktree.id), placeName(byRun.id)]);
    await engine.close();
  }, 30_000);
});
