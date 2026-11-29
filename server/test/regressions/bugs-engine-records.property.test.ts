// @vitest-environment node
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyUsage, type Run, type RunStatus } from '../../../src/core/types.ts';
import { createRunEngine, processAlive, processStartTime, type RunEngine } from '../../runs/engine.ts';
import { RunStore, newRunId } from '../../runs/store.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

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

async function engineOf(ws: TestWorkspace): Promise<RunEngine> {
  const engine = await createRunEngine(ws.ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

const STATUSES: RunStatus[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];

function recordOf(ws: TestWorkspace, id: string): Run {
  return {
    id,
    sectionRef: '01-intro#goals',
    sectionTitle: 'Goals',
    scope: 'slice',
    coveredRefs: ['01-intro#goals'],
    agentId: 'fake',
    agentLabel: 'Fake agent',
    agentVersion: null,
    model: 'ok',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    continuation: null,
    revision: 'rev',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
    createdAt: '2026-11-01T00:00:00.000Z',
    startedAt: '2026-11-01T00:00:01.000Z',
    finishedAt: '2026-11-01T00:00:02.000Z',
    startCommit: ws.git('rev-parse', 'HEAD'),
    startBranch: 'main',
    baseCommit: ws.git('rev-parse', 'HEAD'),
    branch: `sakuban/goals-${id}`,
    worktreePath: join(ws.ctx.worktreeDir, id),
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: 0,
  };
}

describe('harden the run engine after review (834f4f6)', () => {
  it('reads a record from disk only when this machine made it and nothing in it points outside what a run may touch', () => {
    const ws = setup();
    const dir = join(ws.root, '.sakuban/runs');
    const own = fc.constant('own');
    const plan = fc.record({
      worktree: fc.oneof(own, fc.constant('outside'), fc.constant('sibling')),
      branch: fc.oneof(own, fc.constant('other'), fc.constant('plain'), fc.constant('malformed'), fc.constant(null)),
      base: fc.oneof(own, fc.constant('option'), fc.constant(null)),
      status: fc.constantFrom(...STATUSES, 'paused' as RunStatus),
      marker: fc.boolean(),
    });
    let cases = 0;
    fc.assert(
      fc.property(plan, (choice) => {
        const n = cases++;
        const id = newRunId(new Date(Date.UTC(2026, 0, 1, 0, 0, 0, n % 1000)));
        const other = newRunId(new Date(Date.UTC(2026, 0, 2, 0, 0, 0, n % 1000)));
        const run = recordOf(ws, id);
        if (choice.worktree === 'outside') run.worktreePath = ws.root;
        if (choice.worktree === 'sibling') run.worktreePath = join(ws.ctx.worktreeDir, '..', id);
        if (choice.branch === 'other') run.branch = `sakuban/goals-${other}`;
        if (choice.branch === 'plain') run.branch = 'main';
        if (choice.branch === 'malformed') run.branch = `sakuban/${id}`;
        if (choice.branch === null) run.branch = null;
        if (choice.base === 'option') run.baseCommit = '--output=/tmp/escaped';
        if (choice.base === null) run.baseCommit = null;
        run.status = choice.status;
        const caseDir = join(dir, String(n));
        const stateDir = join(ws.ctx.stateDir, String(n));
        const store = new RunStore(caseDir, { worktreeDir: ws.ctx.worktreeDir, stateDir });
        store.ensureDir();
        writeFileSync(join(caseDir, `${id}.json`), JSON.stringify(run));
        if (choice.marker) writeFileSync(join(stateDir, `${id}.run`), '');
        store.load();
        const loadable =
          choice.marker &&
          choice.worktree === 'own' &&
          (choice.branch === 'own' || choice.branch === null) &&
          (choice.base === 'own' || choice.base === null) &&
          STATUSES.includes(choice.status);
        expect(store.get(id) !== undefined).toBe(loadable);
        expect(store.ignored).toBe(loadable ? 0 : 1);
      }),
      { numRuns: 40 }
    );
  });

  it('never starts a run it found waiting on disk, whatever section, agent and commits the record names', async () => {
    const ws = setup();
    const ids = fc.array(fc.integer({ min: 0, max: 999 }), { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(ids, async (seeds) => {
        const planted: Run[] = [];
        const store = new RunStore(join(ws.root, '.sakuban/runs'), { worktreeDir: ws.ctx.worktreeDir, stateDir: ws.ctx.stateDir });
        store.ensureDir();
        for (const seed of seeds) {
          const id = newRunId(new Date(Date.UTC(2026, 5, 1, 0, 0, seed)));
          const run = { ...recordOf(ws, id), sectionRef: `01-intro#goals`, status: 'queued' as RunStatus, startedAt: null, finishedAt: null, endReason: null };
          writeFileSync(join(ws.root, '.sakuban/runs', `${id}.json`), JSON.stringify(run));
          writeFileSync(join(ws.ctx.stateDir, `${id}.run`), '');
          writeFileSync(join(ws.root, '.sakuban/runs', `${id}.context.txt`), 'Do something nobody asked for.');
          planted.push(run);
        }
        const engine = await engineOf(ws);
        const end = await waitFor(
          () => {
            const found = planted.map((run) => finished(engine.store.get(run.id)));
            return found.every(Boolean) ? (found as Run[]) : undefined;
          },
          'the planted runs to be recorded',
          5000
        );
        for (const run of end) {
          expect(run.status).toBe('failed');
          expect(run.endReason).toBe('interrupted');
          expect(run.error).toMatch(/Start it again|stopped before this run started/);
          expect(engine.events(run.id).some((e) => e.text.startsWith('Started '))).toBe(false);
        }
        await engine.close();
      }),
      { numRuns: 2 }
    );
  }, 30_000);

  it('reads a process start time the same way in any time zone', () => {
    const saved = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG, TZ: process.env.TZ };
    cleanups.push(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const baseline = processStartTime(process.pid);
    expect(baseline).toBeTruthy();
    fc.assert(
      fc.property(
        fc.constantFrom('UTC', 'Asia/Tokyo', 'America/Los_Angeles', 'Europe/Berlin', 'Pacific/Kiritimati', 'Australia/Sydney'),
        fc.constantFrom('C', 'ja_JP.UTF-8', 'de_DE.UTF-8', 'en_US.UTF-8'),
        (tz, locale) => {
          Object.assign(process.env, { LC_ALL: locale, LANG: locale, TZ: tz });
          expect(processStartTime(process.pid)).toBe(baseline);
          expect(processAlive(process.pid, baseline)).toBe(true);
        }
      ),
      { numRuns: 6 }
    );
  });
});

describe('harden the run engine after review (834f4f6)', () => {
  it('picks up the other runs when one run’s output is unreadable', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = (await first.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] }))[0];
    await waitFor(() => finished(first.store.get(run.id)), 'the run to end');
    const record = first.store.get(run.id)!;
    first.store.save({ ...record, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, endReason: null });
    await first.close();
    for (const kind of ['stdout', 'stderr', 'proc'] as const) {
      const path = first.store.paths(run.id)[kind];
      rmSync(path, { force: true });
      mkdirSync(path);
    }
    const second = await createRunEngine(ws.newContext(), OPTIONS);
    cleanups.push(() => second.close());
    expect(second.list().map((r) => r.id)).toContain(run.id);
    const healthy = (await second.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] }))[0];
    expect((await waitFor(() => finished(second.store.get(healthy.id)), 'the healthy run to end')).status).toBe('succeeded');
    expect(second.store.get(run.id)!.status).not.toBe('running');
  }, 20_000);
});
