import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import type { Run, RunIsolation } from '../../../src/core/types.ts';
import type { ServerContext } from '../../context.ts';
import type { RepoPaths } from '../../git.ts';
import { git, gitOk } from '../../git.ts';
import { createRunEngine, type PlaceOps, type RunEngine } from '../../runs/engine.ts';
import { placeName, type PlaceLaunch } from '../../runs/places.ts';
import { FAKE_AGENT, INTRO, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace, FAKE_SBX } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 500 };

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace, options: Parameters<typeof createRunEngine>[1] = OPTIONS): Promise<RunEngine> {
  const engine = await createRunEngine(ws.ctx, options);
  cleanups.push(() => engine.close());
  return engine;
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

function standInPlaces(delayMs: number): Partial<PlaceOps> {
  return {
    async makePlace(_ctx: ServerContext, _repo: RepoPaths, run: Run): Promise<RunIsolation> {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { mode: 'sandbox', sandbox: placeName(run.id) };
    },
    async preparePlace(_ctx, _repo, run): Promise<PlaceLaunch> {
      return { isolation: { mode: 'sandbox' }, cwd: run.worktreePath!, env: {}, wrap: (argv) => argv, where: 'in a stand-in sandbox' };
    },
    async collectPlace(_ctx, _repo, run) {
      const wt = run.worktreePath!;
      await gitOk(wt, ['add', '-A']);
      const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
      if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
      return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
    },
    placeExists: async () => true,
    async removePlace() {},
    async stopPlace() {},
  };
}

describe('harden the run engine after review (834f4f6)', () => {
  it('starts every run only once its own worktree exists, however many requests arrive together', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (slots) => {
        for (const first of [1, 2]) {
          for (const second of [1, 2]) {
            const ws = setup({ maxParallelRuns: slots });
            const engine = await engineOf(ws);
            const batch = (count: number) =>
              engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: Array.from({ length: count }, () => ({ agentId: 'fake', model: 'ok' })) });
            const runs = (await Promise.all([batch(first), batch(second)])).flat();
            const ends = await Promise.all(runs.map((run) => done(engine, run.id)));
            expect(ends.map((run) => run.error)).toEqual(Array(runs.length).fill(null));
            expect(ends.every((run) => run.status === 'succeeded')).toBe(true);
            for (const run of runs) {
              const texts = engine.events(run.id).map((e) => e.text);
              expect(texts.some((text) => text.startsWith('Created worktree'))).toBe(true);
              expect(texts.some((text) => text.startsWith('Started Fake agent'))).toBe(true);
              expect(texts.some((text) => text.includes('worktree is missing'))).toBe(false);
            }
            await engine.close();
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('makes one continuation when several requests for the same run arrive together', async () => {
    const ws = setup();
    cleanups.push(installFakeClaude());
    const engine = await engineOf(ws);
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const callers of [2, 3, 4]) {
          const [parent] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
          await done(engine, parent.id);
          ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', `Build a feature, for caller ${callers}.`));
          const answers = await Promise.allSettled(Array.from({ length: callers }, () => engine.cont(parent.id)));
          expect(answers.filter((answer) => answer.status === 'fulfilled')).toHaveLength(1);
          const rejected = answers.filter((answer) => answer.status === 'rejected') as PromiseRejectedResult[];
          expect(rejected.every((answer) => answer.reason?.status === 409)).toBe(true);
          expect(engine.store.all().filter((run) => run.parentRunId === parent.id)).toHaveLength(1);
          ws.write('spec/01-intro.md', INTRO);
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);

  it('gives the slot of a run that could not start to the next one, whatever the order they were asked in', async () => {
    const ws = setup({
      maxParallelRuns: 1,
      agents: {
        fake: { label: 'Fake agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'claude-stream-json', models: ['ok'] },
        needy: { label: 'Needy agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'text' },
      },
    });
    const engine = await engineOf(ws);
    const orders = [2].flatMap((length) =>
      Array.from({ length: 2 ** length }, (_, mask) => Array.from({ length }, (_, index) => Boolean(mask & (1 << index))))
    );
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const bools of orders) {
          const targets = bools.map((bad) => (bad ? { agentId: 'needy' } : { agentId: 'fake', model: 'ok' }));
          const runs = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets });
          const ends = await Promise.all(runs.map((run) => done(engine, run.id)));
          ends.forEach((end, i) => {
            if (bools[i]) expect(end).toMatchObject({ status: 'failed', endReason: 'spawn-failed' });
            else expect(end.status).toBe('succeeded');
          });
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);
});

describe('give an isolated run its slot once its place is ready (3e77d00)', () => {
  it('starts every isolated run whose place became ready after the request was answered', async () => {
    const delays = fc.integer({ min: 0, max: 30 });
    await fc.assert(
      fc.asyncProperty(delays, async (delay) => {
        for (const count of [1, 2, 3]) {
          cleanups.push(installFakeClaude());
          const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } }, sandbox: { sbx: FAKE_SBX } });
          cleanups.push(ws.cleanup);
          const engine = await engineOf(ws, { ...OPTIONS, places: standInPlaces(delay) });
          const runs: Run[] = [];
          for (let i = 0; i < count; i++) {
            const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'ok' }] });
            runs.push(run);
          }
          const ends = await Promise.all(runs.map((run) => done(engine, run.id)));
          expect(ends.map((run) => run.status)).toEqual(Array(count).fill('succeeded'));
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);
});
