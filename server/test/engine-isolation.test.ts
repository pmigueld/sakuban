/**
 * How the engine treats an isolated run, with its sandbox replaced by a stand-in that works in the
 * run's worktree: the place is made in the background and the run starts once it is ready, the
 * agent is started through the place, its work is brought out when it ends, the workspace's
 * commands are not run, and a run is never carried on somewhere its author no longer asks for.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Run, RunIsolation } from '../../src/core/types.ts';
import { createApp } from '../app.ts';
import { createContext, type ServerContext } from '../context.ts';
import { git, gitOk, type RepoInfo } from '../git.ts';
import { createRunEngine, READ_ONLY_REASON, type PlaceOps, type RunEngine } from '../runs/engine.ts';
import { placeName, removePlace, type PlaceLaunch } from '../runs/places.ts';
import { engineFor, register as registerRuns } from '../runs/routes.ts';
import { newRunId } from '../runs/store.ts';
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
  stopped: string[];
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
    async stopPlace(_ctx, isolation) {
      calls.stopped.push(isolation.mode === 'sandbox' ? isolation.sandbox : isolation.volume);
    },
  };
}

async function setUp(scripts?: { setup?: unknown; check?: unknown }): Promise<{ ws: TestWorkspace; engine: RunEngine; calls: Calls }> {
  cleanups.push(installFakeClaude());
  const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } }, scripts });
  cleanups.push(ws.cleanup);
  const calls: Calls = { made: [], prepared: [], collected: [], removed: [], stopped: [], exists: true, release: () => {} };
  const engine = await createRunEngine(ws.ctx, { pollMs: 50, killGraceMs: 500, places: standInPlaces(calls) });
  cleanups.push(() => engine.close());
  return { ws, engine, calls };
}

const start = (engine: RunEngine) => engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'ok' }] });

/** An engine whose places are the stand-in, changed by the test before it is made. */
async function setUpWith(change: (places: Partial<PlaceOps>, calls: Calls) => void): Promise<{ ws: TestWorkspace; engine: RunEngine; calls: Calls }> {
  cleanups.push(installFakeClaude());
  const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } } });
  cleanups.push(ws.cleanup);
  const calls: Calls = { made: [], prepared: [], collected: [], removed: [], stopped: [], exists: true, release: () => {} };
  const places = standInPlaces(calls);
  change(places, calls);
  const engine = await createRunEngine(ws.ctx, { pollMs: 50, killGraceMs: 500, places });
  cleanups.push(() => engine.close());
  return { ws, engine, calls };
}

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

describe('a server that stops owning the workspace', () => {
  it('waits for a place that is still being made before letting go', async () => {
    const { engine, calls } = await setUp();
    const [run] = await start(engine);
    expect(calls.made).toEqual([run.id]);

    let closed = false;
    const closing = engine.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(closed).toBe(false); // still making the place
    calls.release();
    await closing;
    expect(closed).toBe(true);
    // Nothing was started: the run was still waiting for its place.
    expect(calls.prepared).toEqual([]);
    expect(engine.get(run.id)?.status).toBe('queued');
  });

  it('removes the place of a run the last server left queued', async () => {
    const { ws, engine, calls } = await setUp();
    const [run] = await start(engine);
    const closing = engine.close();
    calls.release(); // the place was made just as the server stopped
    await closing;
    expect(engine.get(run.id)?.status).toBe('queued');

    const fresh = await createRunEngine(ws.newContext(), { pollMs: 50, places: standInPlaces(calls) });
    cleanups.push(() => fresh.close());
    const ended = await waitFor(() => finished(fresh.get(run.id)), 'the run to be recorded');
    expect(calls.removed).toEqual([placeName(run.id)]);
    expect(ended.status).toBe('failed');
    expect(ended.endReason).toBe('interrupted');
    expect(ended.error).toContain('Sakuban stopped before this run started');
  });

  it('leaves the place alone when what was left queued belongs to a continuation', async () => {
    const { ws, engine, calls } = await setUp();
    calls.release();
    const [parent] = await start(engine);
    await waitFor(() => finished(engine.get(parent.id)), 'the run to end');

    // A continuation shares its parent's place, which holds the parent's work.
    const child = {
      ...engine.get(parent.id)!,
      id: newRunId(),
      parentRunId: parent.id,
      continuation: 'changes' as const,
      status: 'queued' as const,
      startedAt: null,
      finishedAt: null,
      outcome: null,
    };
    engine.store.save(child);
    await engine.close();

    const fresh = await createRunEngine(ws.newContext(), { pollMs: 50, places: standInPlaces(calls) });
    cleanups.push(() => fresh.close());
    const ended = await waitFor(() => finished(fresh.get(child.id)), 'the continuation to be recorded');
    expect(ended.endReason).toBe('interrupted');
    expect(calls.removed).not.toContain(placeName(parent.id));
  });

  it('waits for the work being brought out before letting go', async () => {
    let releaseCollect = () => {};
    const collecting = new Promise<void>((resolve) => (releaseCollect = resolve));
    const { engine, calls } = await setUpWith((places) => {
      places.collectPlace = async (_ctx, _repo, run) => {
        calls.collected.push(run.id);
        await collecting;
        const wt = run.worktreePath!;
        await gitOk(wt, ['add', '-A']);
        const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
        if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
        return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
      };
    });
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => calls.collected.length === 1, 'the collect to begin');

    let closed = false;
    const closing = engine.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(closed).toBe(false); // still bringing the work out
    releaseCollect();
    await closing;
    expect(closed).toBe(true);
    expect(engine.get(run.id)?.status).toBe('succeeded');
  });

  it('recovers a queued record with a process record as running, and keeps its place', async () => {
    const { ws, engine, calls } = await setUp();
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');

    // A live process, as the agent would be had the server stopped between writing the process
    // record and writing the run as running.
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    cleanups.push(() => {
      try {
        process.kill(sleeper.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
    });
    const spawnedAt = '2026-11-19T10:00:00.000Z';
    engine.store.writeProc(run.id, { pid: sleeper.pid!, startTime: null, spawnedAt, stdoutOffset: 0, stderrOffset: 0 });
    engine.store.save({ ...engine.get(run.id)!, status: 'queued', startedAt: null, finishedAt: null, endReason: null, outcome: null });
    await engine.close();

    const fresh = await createRunEngine(ws.newContext(), { pollMs: 50, places: standInPlaces(calls) });
    cleanups.push(() => fresh.close());
    const followed = await waitFor(() => (fresh.get(run.id)?.status === 'running' ? fresh.get(run.id) : undefined), 'the run to be followed again');
    expect(followed.startedAt).toBe(spawnedAt);
    expect(fresh.events(run.id).some((e) => e.text.includes('restarted; following this run again'))).toBe(true);
    expect(calls.removed).not.toContain(placeName(run.id));
  });

  it('does not start an agent when it lets go while the place is being readied', async () => {
    let ready = () => {};
    const readied = new Promise<void>((resolve) => (ready = resolve));
    const { ws, engine, calls } = await setUpWith((places) => {
      places.preparePlace = async (_ctx, _repo, run) => {
        calls.prepared.push(run.id);
        await readied;
        return { isolation: { mode: 'sandbox' }, cwd: run.worktreePath!, env: {}, wrap: (argv) => argv, where: 'in a stand-in sandbox' };
      };
    });
    const [run] = await start(engine);
    calls.release(); // the place is made
    await waitFor(() => calls.prepared.length === 1, 'the agent to be readied');

    // The server lets go while the place is being readied; it waits for that to settle, so the stop
    // it asks for is done before the workspace is let go.
    const closing = engine.close();
    ready();
    await closing;

    // No agent was started, and what had been started of the place was stopped.
    expect(existsSync(join(ws.log, `${run.id}.args.json`))).toBe(false);
    expect(calls.stopped).toEqual([placeName(run.id)]);
    expect(engine.get(run.id)?.status).toBe('queued');
  });
});

describe('bringing the work out', () => {
  it('fails the run and keeps its place when the work cannot be brought out', async () => {
    const { engine, calls } = await setUpWith((places) => {
      places.collectPlace = async (_ctx, _repo, run) => {
        calls.collected.push(run.id);
        throw new Error('the daemon said no');
      };
    });
    calls.release();
    const [run] = await start(engine);
    const ended = await waitFor(() => finished(engine.get(run.id)), 'the run to end');

    expect(ended.status).toBe('failed');
    expect(ended.endReason).toBe('bring-out-failed');
    expect(ended.error).toBe(
      'The work could not be brought out of its sandbox: the daemon said no. It is kept there; continuing the run, or bringing it out again, tries again.'
    );
    // The branch's old head is not presented as its work, and nothing removed its place.
    expect(ended.outcome).toBeNull();
    expect(calls.removed).toEqual([]);
    expect(engine.events(run.id).some((e) => e.text.startsWith('Brought the work out'))).toBe(false);
  });

  it('brings the work out again when asked, and restores the agent’s own ending', async () => {
    let attempts = 0;
    const { engine, calls } = await setUpWith((places) => {
      places.collectPlace = async (_ctx, _repo, run) => {
        attempts++;
        calls.collected.push(run.id);
        if (attempts === 1) throw new Error('the daemon said no');
        const wt = run.worktreePath!;
        await gitOk(wt, ['add', '-A']);
        const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
        if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
        return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
      };
    });
    calls.release();
    const [run] = await start(engine);
    const failed = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    expect(failed.endReason).toBe('bring-out-failed');
    expect(failed.agentEnding).toMatchObject({ status: 'succeeded', endReason: 'completed', error: null });

    const restored = await engine.bringOutAgain(run.id);
    expect(restored.status).toBe('succeeded');
    expect(restored.endReason).toBe('completed');
    expect(restored.error).toBeNull();
    expect(restored.agentEnding).toBeNull();
    // The work it brought out is now its outcome.
    expect(restored.outcome?.files.map((f) => f.path)).toContain('work.txt');
    const log = engine.events(run.id).map((e) => e.text);
    expect(log.some((text) => text.startsWith('Brought the work out of its sandbox again'))).toBe(true);
    expect(log.some((text) => text.startsWith('The run’s own ending is back'))).toBe(true);
  });

  it('does not delete or remove the worktree while the work is being brought out', async () => {
    let attempts = 0;
    let releaseCollect = () => {};
    const blocked = new Promise<void>((resolve) => (releaseCollect = resolve));
    const { engine, calls } = await setUpWith((places) => {
      places.collectPlace = async (_ctx, _repo, run) => {
        attempts++;
        if (attempts === 1) throw new Error('the daemon said no');
        await blocked;
        const wt = run.worktreePath!;
        await gitOk(wt, ['add', '-A']);
        const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
        if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
        return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
      };
    });
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');

    const bringing = engine.bringOutAgain(run.id);
    await waitFor(() => attempts === 2, 'the bring-out to begin');
    await expect(engine.deleteRun(run.id)).rejects.toThrow(/being brought out/);
    await expect(engine.removeWorktree(run.id)).rejects.toThrow(/being brought out/);
    releaseCollect();
    expect((await bringing).endReason).toBe('completed');
  });

  it('restores a stranded parent’s ending when its continuation brings the work out', async () => {
    let attempts = 0;
    const { ws, engine, calls } = await setUpWith((places) => {
      places.collectPlace = async (_ctx, _repo, run) => {
        attempts++;
        if (run.parentRunId === null && attempts === 1) throw new Error('the daemon said no');
        const wt = run.worktreePath!;
        await gitOk(wt, ['add', '-A']);
        const changed = (await git(wt, ['diff', '--cached', '--quiet'])).code !== 0;
        if (changed) await gitOk(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Sakuban: work left uncommitted, in the sandbox']);
        return { head: await gitOk(wt, ['rev-parse', 'HEAD']), committed: changed };
      };
    });
    calls.release();
    const [parent] = await start(engine);
    const stranded = await waitFor(() => finished(engine.get(parent.id)), 'the run to end');
    expect(stranded.endReason).toBe('bring-out-failed');

    ws.write('spec/01-intro.md', ws.read('spec/01-intro.md').replace('Goals', 'Goals, changed'));
    const child = await engine.cont(parent.id);
    await waitFor(() => finished(engine.get(child.id)), 'the continuation to end');

    const settled = engine.get(parent.id)!;
    expect(settled.status).toBe('succeeded');
    expect(settled.endReason).toBe('completed');
    expect(settled.agentEnding).toBeNull();
    expect(settled.outcome?.files.map((f) => f.path)).toContain('work.txt');
    expect(engine.events(parent.id).some((e) => e.text.includes(`Run ${child.id} brought out`))).toBe(true);
  });
});

describe('removing a place', () => {
  it('keeps the run and its worktree when its place cannot be removed', async () => {
    const { engine, calls } = await setUpWith((places) => {
      places.removePlace = async () => {
        throw new Error('the run’s sandbox could not be removed: the sandbox is still there');
      };
    });
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');

    await expect(engine.deleteRun(run.id)).rejects.toThrow(/sandbox is still there/);
    expect(engine.get(run.id)).toBeDefined();
    expect(existsSync(engine.get(run.id)!.worktreePath!)).toBe(true);

    await expect(engine.removeWorktree(run.id)).rejects.toThrow(/sandbox is still there/);
    expect(engine.get(run.id)!.worktreeRemoved).toBe(false);
    expect(existsSync(engine.get(run.id)!.worktreePath!)).toBe(true);
  });

  it('keeps the run and its worktree when the program that would remove its place is missing', async () => {
    const { engine, calls } = await setUpWith((places) => {
      places.removePlace = removePlace; // the real one, with no `sbx` to be found
    });
    calls.release();
    const [run] = await start(engine);
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');

    const path = process.env.PATH;
    process.env.PATH = join(process.cwd(), '.no-programs-here');
    try {
      await expect(engine.deleteRun(run.id)).rejects.toThrow(/sandbox tool is not available/);
    } finally {
      process.env.PATH = path;
    }
    expect(engine.get(run.id)).toBeDefined();
    expect(existsSync(engine.get(run.id)!.worktreePath!)).toBe(true);
  });
});

describe('the bring-out route', () => {
  it('answers 409 in a copy that only reads runs', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const ctx = createContext(ws.root, { home: ws.home, runMode: 'read-only' });
    const { app, close } = await createApp(ctx, [registerRuns]);
    const server: Server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
      close();
      engineFor(ctx)?.close();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as AddressInfo).port;

    const response = await fetch(`http://127.0.0.1:${port}/api/runs/20260101-000000000-abcdef/bring-out`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe(READ_ONLY_REASON);
  });
});
