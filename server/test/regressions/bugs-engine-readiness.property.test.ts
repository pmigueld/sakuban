// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerEvent } from '../../../src/core/types.ts';
import { createApp } from '../../app.ts';
import { engineFor, register as registerRuns } from '../../runs/routes.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

async function appFor(ws: TestWorkspace, ctx = ws.ctx) {
  const { watcher, close } = await createApp(ctx, [registerRuns]);
  cleanups.push(() => {
    engineFor(ctx)?.close();
    close();
  });
  const events: ServerEvent[] = [];
  cleanups.push(ctx.bus.subscribe((event) => events.push(event)));
  return { watcher, events, engine: engineFor(ctx)! };
}

describe('four faults between a new card and its first run (9ad3b30)', () => {
  it('reports a repository made, first commits and a merge begun outside Sakuban, with no chapter changed', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const commits of [1, 2, 3]) {
          const ws = setup({ noCommit: true });
          const gitDir = join(ws.root, '.git');
          const elsewhere = join(ws.home, 'held-git');
          renameSync(gitDir, elsewhere);
          const { watcher, events } = await appFor(ws);
          expect((await watcher.open()).runs).toMatchObject({ available: false, blocker: 'no-repository' });

          renameSync(elsewhere, gitDir);
          await watcher.flush();
          expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, blocker: 'no-commits' } });

          for (let i = 0; i < commits; i++) {
            ws.git('-c', 'user.name=A', '-c', 'user.email=a@example.com', 'commit', '-q', '--allow-empty', '-m', `outside ${i}`);
            await watcher.flush();
            expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: true, reason: null } });
          }

          writeFileSync(join(gitDir, 'MERGE_HEAD'), ws.git('rev-parse', 'HEAD'));
          await watcher.flush();
          expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, blocker: 'operation' } });
          expect(events.filter((event) => event.type === 'files')).toEqual([]);
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});

describe('read the repository when it changes, and keep found agents on screen (8cf1ac6)', () => {
  it('says nothing about the repository the first time it is read, and nothing while nothing changes', async () => {
    const ws = setup();
    const { watcher, events } = await appFor(ws);
    expect((await watcher.open()).runs).toEqual({ available: true, reason: null });
    expect(events).toEqual([]);
    await watcher.tick();
    await watcher.tick();
    expect(events).toEqual([]);
  });

  it('asks git nothing on a tick while the repository and the chapters are as they were', async () => {
    const ws = setup();
    const { watcher, events } = await appFor(ws);
    await watcher.open();
    const real = process.env.PATH!.split(':').map((dir) => join(dir, 'git')).find((file) => existsSync(file));
    expect(real).toBeTruthy();
    const shim = mkdtempSync(join(tmpdir(), 'sakuban-git-shim-'));
    cleanups.push(() => {
      process.env.PATH = savedPath;
    });
    const savedPath = process.env.PATH;
    const log = join(shim, 'calls.log');
    mkdirSync(shim, { recursive: true });
    writeFileSync(join(shim, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(shim, 'git'), 0o755);
    process.env.PATH = `${shim}:${savedPath}`;
    try {
      await watcher.tick();
      await watcher.tick();
    } finally {
      process.env.PATH = savedPath;
    }
    expect(existsSync(log) ? readFileSync(log, 'utf8') : '').toBe('');
    expect(events).toEqual([]);
  });

  it('leaves the run lock with the server that has it through any number of scans, until the workspace is opened again', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scans of [1, 2, 3]) {
          for (const written of [0, 1, 2]) {
            const ws = setup();
            const first = await appFor(ws);
            const standbyCtx = ws.newContext();
            const second = await appFor(ws, standbyCtx);
            expect((await first.watcher.open()).runs.available).toBe(true);
            expect((await second.watcher.open()).runs).toMatchObject({ available: false, blocker: 'other-server' });
            first.engine.close();
            for (let i = 0; i < written; i++) ws.write('spec/01-intro.md', `${INTRO}\nA line written while the first server was stopping ${i}.\n`);
            for (let i = 0; i < scans; i++) {
              const answer = await second.watcher.flush();
              expect(second.engine.isOwner).toBe(false);
              expect(answer.runs).toMatchObject({ available: false, blocker: 'other-server' });
            }
            expect(second.engine.isOwner).toBe(false);
            expect((await second.watcher.open()).runs.available).toBe(true);
            expect(second.engine.isOwner).toBe(true);
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});

