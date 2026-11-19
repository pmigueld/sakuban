/**
 * How the engine treats an isolated run, with its sandbox replaced by a stand-in that works in the
 * run's worktree: the place is made in the background and the run starts once it is ready, the
 * agent is started through the place, its work is brought out when it ends, the workspace's
 * commands are not run, and a run is never carried on somewhere its author no longer asks for.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Run, RunIsolation } from '../../src/core/types.ts';
import type { ServerContext } from '../context.ts';
import { git, gitOk, type RepoInfo } from '../git.ts';
import { createRunEngine, type PlaceOps, type RunEngine } from '../runs/engine.ts';
import { placeName, type PlaceLaunch } from '../runs/places.ts';
import { finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

// The sandbox tool may not be on this machine; the engine is what is tested here, not `sbx`.
vi.mock('../isolation.ts', async (original) => ({
  ...(await original<typeof import('../isolation.ts')>()),
  isolationProblem: async () => null,
}));

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

interface Calls {
  made: string[];
  prepared: string[];
  collected: string[];
  removed: string[];
  exists: boolean;
  /** Resolves the place being made; the run waits for it. */
  release: () => void;
}

/** A sandbox that is the run's worktree, so the stand-in `claude` can work in it. */
function standInPlaces(calls: Calls): Partial<PlaceOps> {
  let ready: Promise<void> = new Promise((resolve) => (calls.release = resolve));
  return {
    async makePlace(_ctx: ServerContext, _repo: RepoInfo, run: Run): Promise<RunIsolation> {
      calls.made.push(run.id);
      await ready;
      ready = Promise.resolve();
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
  };
}

async function setUp(scripts?: { setup?: unknown; check?: unknown }): Promise<{ ws: TestWorkspace; engine: RunEngine; calls: Calls }> {
  cleanups.push(installFakeClaude());
  const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } }, scripts });
  cleanups.push(ws.cleanup);
  const calls: Calls = { made: [], prepared: [], collected: [], removed: [], exists: true, release: () => {} };
  const engine = await createRunEngine(ws.ctx, { pollMs: 50, killGraceMs: 500, places: standInPlaces(calls) });
  cleanups.push(() => engine.close());
  return { ws, engine, calls };
}

const start = (engine: RunEngine) => engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'ok' }] });

describe('an isolated run', () => {
  it('is answered at once, waits for its place, starts in it once it is ready, and comes back through it', async () => {
    const { ws, engine, calls } = await setUp();
    const [run] = await start(engine);
    // The request is answered while the place is still being made, and nothing has started.
    expect(run.status).toBe('queued');
    expect(calls.made).toEqual([run.id]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls.prepared).toEqual([]);

    calls.release();
    const ended = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    expect(ended.status).toBe('succeeded');
    expect(ended.isolation).toEqual({ mode: 'sandbox', sandbox: placeName(run.id) });
    expect(calls.prepared).toEqual([run.id]);
    expect(calls.collected).toEqual([run.id]);
    // The stand-in agent's work came back as a commit on the run's branch.
    expect(ended.outcome?.files.map((f) => f.path)).toContain('work.txt');
    expect(readFileSync(join(ended.worktreePath!, 'work.txt'), 'utf8')).toContain(`started ${run.id}`);
    // It was told it is in a sandbox, so it turns MCP servers off.
    const args = JSON.parse(readFileSync(join(ws.log, `${run.id}.args.json`), 'utf8')) as string[];
    expect(args).toContain('--strict-mcp-config');
    const log = engine.events(run.id).map((e) => e.text);
    expect(log.some((text) => text.includes('in a stand-in sandbox'))).toBe(true);
    expect(log.some((text) => text.startsWith('Brought the work out of its sandbox'))).toBe(true);
  });

  it('does not run the workspace’s setup and check commands, and says so', async () => {
    const { ws, engine, calls } = await setUp({ setup: [process.execPath, '-e', 'require("fs").writeFileSync("setup-ran", "")'], check: [process.execPath, '-e', '0'] });
    calls.release();
    const [run] = await start(engine);
    const ended = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    expect(ended.status).toBe('succeeded');
    expect(ended.setup ?? null).toBeNull();
    expect(ended.check ?? null).toBeNull();
    expect(existsSync(join(ended.worktreePath!, 'setup-ran'))).toBe(false);
    expect(existsSync(join(ws.root, 'setup-ran'))).toBe(false);
    expect(engine.events(run.id).some((e) => e.text.includes('setup and check commands are not run for an isolated run'))).toBe(true);
  });

  it('is not carried on once its place is gone, nor when its agent is now set to run elsewhere', async () => {
    const { ws, engine, calls } = await setUp();
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    ws.write('spec/01-intro.md', ws.read('spec/01-intro.md').replace('Goals', 'Goals, changed'));

    calls.exists = false;
    await expect(engine.cont(run.id)).rejects.toThrow(/sandbox has been removed/);

    calls.exists = true;
    // The author has since moved Claude Code back onto the machine, while the run's work is in a sandbox.
    await engine.close();
    const config = JSON.parse(readFileSync(join(ws.home, 'config.json'), 'utf8'));
    config.agents.claude = { isolation: 'off' };
    writeFileSync(join(ws.home, 'config.json'), JSON.stringify(config));
    const fresh = await createRunEngine(ws.newContext(), { pollMs: 50, places: standInPlaces(calls) });
    cleanups.push(() => fresh.close());
    await expect(fresh.cont(run.id)).rejects.toThrow(/ran in a sandbox, and Claude Code is now set to run on your machine/);
  });

  it('takes its place with it when its worktree is removed or it is deleted', async () => {
    const { engine, calls } = await setUp();
    calls.release();
    const [one] = await start(engine);
    const [two] = await start(engine);
    await waitFor(() => finished(engine.get(one.id)) && finished(engine.get(two.id)), 'both runs to end');
    await engine.removeWorktree(one.id);
    expect(calls.removed).toEqual([placeName(one.id)]);
    await engine.deleteRun(two.id);
    expect(calls.removed).toEqual([placeName(one.id), placeName(two.id)]);
  });

  it('removes a place that could not be made, and does not start', async () => {
    cleanups.push(installFakeClaude());
    const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } } });
    cleanups.push(ws.cleanup);
    const removed: string[] = [];
    const engine = await createRunEngine(ws.ctx, {
      pollMs: 50,
      places: {
        makePlace: async () => {
          throw new Error('the sandbox tool said no');
        },
        removePlace: async (_ctx, isolation) => {
          removed.push(isolation.mode === 'sandbox' ? isolation.sandbox : isolation.volume);
        },
      },
    });
    cleanups.push(() => engine.close());
    const [run] = await start(engine);
    const ended = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    expect(ended.status).toBe('failed');
    expect(ended.error).toBe('The run’s sandbox could not be made: the sandbox tool said no');
    expect(removed).toEqual([placeName(run.id)]);
  });
});
