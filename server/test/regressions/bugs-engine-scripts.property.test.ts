// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run } from '../../../src/core/types.ts';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { INTRO, OTHER, finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 400 };
const FILES = { 'spec/01-intro.md': INTRO, 'spec/02-other.md': OTHER, 'src/app.txt': 'app\n', '.gitignore': 'deps/\n' };
const node = (code: string) => [process.execPath, '-e', code];

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(scripts: { setup?: unknown; check?: unknown }, maxParallelRuns?: number): TestWorkspace {
  const ws = makeWorkspace({ files: FILES, scripts, maxParallelRuns });
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace): Promise<RunEngine> {
  const engine = await createRunEngine(ws.ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);
const settled = (engine: RunEngine, id: string) =>
  waitFor(() => {
    const run = finished(engine.store.get(id));
    return run && (!run.check || run.check.finishedAt !== null) ? run : undefined;
  }, `run ${id} to be checked`);
const agentStarted = (ws: TestWorkspace, run: Run) => existsSync(join(ws.log, `${run.id}.stdin.txt`));
const worktreeStatus = (run: Run) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: run.worktreePath!, encoding: 'utf8' });

describe('run setup and check as lifecycle phases (e1bfca9)', () => {
  it('starts the agent only when setup passed, and records the result either way', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const code of [0, 1, 4, 127]) {
          const ws = setup({ setup: node(`const fs=require('fs');fs.mkdirSync('deps',{recursive:true});fs.writeFileSync('deps/setup','x');process.exit(${code})`) });
          const engine = await engineOf(ws);
          const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
          const end = await done(engine, run.id);
          expect(end.setup).toMatchObject({ passed: code === 0, exitCode: code });
          if (code === 0) {
            expect(end.setup!.error).toBeNull();
            expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed' });
            expect(agentStarted(ws, end)).toBe(true);
            expect(readFileSync(join(end.worktreePath!, 'deps/setup'), 'utf8')).toBe('x');
            expect(Date.parse(end.setup!.finishedAt!)).toBeLessThanOrEqual(Date.parse(end.startedAt!));
          } else {
            expect(end).toMatchObject({ status: 'failed', endReason: 'setup-failed', startedAt: null });
            expect(end.error).toMatch(/Setup failed/);
            expect(agentStarted(ws, end)).toBe(false);
            expect(readFileSync(join(end.worktreePath!, 'deps/setup'), 'utf8')).toBe('x');
          }
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);
});

describe('run setup and check as lifecycle phases (e1bfca9)', () => {
  const meddle = (code: number) =>
    node(
      `const fs=require('fs');fs.appendFileSync('src/app.txt','changed\\n');fs.writeFileSync('junk.txt','x');fs.mkdirSync('deps',{recursive:true});fs.writeFileSync('deps/cache','x');process.exit(${code})`
    );

  it('runs after a succeeded agent only, keeps the run’s ending, and undoes what it changed', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scenario of ['ok', 'fail'] as const) {
          for (const code of [0, 2]) {
            const ws = setup({ check: meddle(code) });
            const engine = await engineOf(ws);
            const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: scenario }] });
            const end = await done(engine, run.id);
            if (scenario === 'fail') {
              expect(end.status).toBe('failed');
              expect(end.check ?? null).toBeNull();
            } else {
              const checked = await settled(engine, run.id);
              expect(checked).toMatchObject({ status: 'succeeded', endReason: 'completed' });
              expect(checked.check).toMatchObject({ passed: code === 0, exitCode: code });
              expect(Date.parse(checked.agentExitedAt!)).toBeLessThanOrEqual(Date.parse(checked.check!.startedAt));
              expect(worktreeStatus(checked)).toBe('');
              expect(readFileSync(join(checked.worktreePath!, 'src/app.txt'), 'utf8')).toBe('app\n');
              expect(existsSync(join(checked.worktreePath!, 'junk.txt'))).toBe(false);
              expect(readFileSync(join(checked.worktreePath!, 'deps/cache'), 'utf8')).toBe('x');
            }
            await engine.close();
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('keeps a worktree with a command running from being removed, handed on or its run deleted', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const op of ['delete the run', 'remove its worktree', 'continue it']) {
          const ws = setup({ check: node('setInterval(() => {}, 1000)') });
          const engine = await engineOf(ws);
          const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
          await waitFor(() => engine.store.get(run.id)?.check?.startedAt, 'the check to start');
          const attempt =
            op === 'delete the run' ? engine.deleteRun(run.id) : op === 'remove its worktree' ? engine.removeWorktree(run.id) : engine.cont(run.id);
          await expect(attempt).rejects.toMatchObject({ status: 409 });
          expect(engine.store.get(run.id)!.status).toBe('succeeded');
          expect(existsSync(engine.store.get(run.id)!.worktreePath!)).toBe(true);
          await engine.cancel(run.id);
          const end = await settled(engine, run.id);
          expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed' });
          expect(end.check).toMatchObject({ passed: false, error: 'Stopped' });
          expect(worktreeStatus(end)).toBe('');
          await engine.deleteRun(run.id);
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 40_000);

  it('keeps when the agent exited apart from when the server finished recording the run', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const scenario of ['ok', 'fail'] as const) {
          const ws = setup({});
          const engine = await engineOf(ws);
          const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: scenario }] });
          const end = await done(engine, run.id);
          const exit = JSON.parse(readFileSync(engine.store.paths(run.id).exit, 'utf8')) as { at: string };
          expect(end.agentExitedAt).toBe(exit.at);
          expect(Date.parse(end.startedAt!)).toBeLessThanOrEqual(Date.parse(end.agentExitedAt!));
          expect(Date.parse(end.agentExitedAt!)).toBeLessThanOrEqual(Date.parse(end.finishedAt!));
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});
