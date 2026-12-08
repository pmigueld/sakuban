import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import type { RunIsolation } from '../../../src/core/types.ts';
import type { ServerContext } from '../../context.ts';
import { git, gitOk, type RepoPaths } from '../../git.ts';
import { createRunEngine, type PlaceOps } from '../../runs/engine.ts';
import { placeName, removePlace, type PlaceLaunch } from '../../runs/places.ts';
import { finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace, FAKE_SBX } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function isolationOf(mode: 'container' | 'sandbox', id: string): RunIsolation {
  return mode === 'container' ? { mode: 'container', volume: placeName(id), image: 'node:24-bookworm' } : { mode: 'sandbox', sandbox: placeName(id) };
}

describe('a server waits for its places, and stranded work can come out again (7d596ca)', () => {
  it('refuses to remove a place when the program that reaches it is missing, naming what to install', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const empty = mkdtempSync(join(tmpdir(), 'sakuban-no-programs-'));
    cleanups.push(() => {
      process.env.PATH = saved;
    });
    const saved = process.env.PATH;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100 }), async (n) => {
        for (const mode of ['container', 'sandbox'] as const) {
          const id = `20261119-${String(Date.now()).slice(-9)}-${String(n).padStart(6, '0')}`;
          process.env.PATH = empty;
          try {
            await expect(removePlace(ws.ctx, isolationOf(mode, id))).rejects.toThrow(
              mode === 'container' ? /Docker is not available/ : /sandbox tool is not available/
            );
          } finally {
            process.env.PATH = saved;
          }
        }
      }),
      { numRuns: 3 }
    );
  });

  it('keeps the run, its worktree and its place when the removal cannot be attempted', async () => {
    cleanups.push(installFakeClaude());
    const programs = mkdtempSync(join(tmpdir(), 'sakuban-sbx-'));
    symlinkSync(FAKE_SBX, join(programs, 'sbx'));
    const pathBefore = process.env.PATH;
    process.env.PATH = `${programs}${delimiter}${pathBefore}`;
    cleanups.push(() => {
      process.env.PATH = pathBefore;
      rmSync(programs, { recursive: true, force: true });
    });
    const ws = makeWorkspace({ agents: { claude: { isolation: 'sandbox' } } });
    cleanups.push(ws.cleanup);
    const places: Partial<PlaceOps> = {
      async makePlace(_ctx: ServerContext, _repo: RepoPaths, run) {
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
      async stopPlace() {},
      removePlace,
    };
    const engine = await createRunEngine(ws.ctx, { pollMs: 10, killGraceMs: 400, places });
    cleanups.push(() => engine.close());
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'ok' }] });
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const saved = process.env.PATH;
    process.env.PATH = mkdtempSync(join(tmpdir(), 'sakuban-no-programs-'));
    try {
      await expect(engine.deleteRun(run.id)).rejects.toThrow(/sandbox tool is not available/);
      expect(engine.get(run.id)).toBeDefined();
      expect(engine.get(run.id)!.worktreeRemoved).toBe(false);
      expect(existsSync(engine.get(run.id)!.worktreePath!)).toBe(true);
    } finally {
      process.env.PATH = saved;
    }
  }, 30_000);
});
