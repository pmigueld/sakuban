import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import type { Run } from '../../../src/core/types.ts';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 300 };

let cleanups: Array<() => unknown> = [];
let sequence = 0;

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch {}
  }
  cleanups = [];
});

const node = (code: string) => [process.execPath, '-e', code];

function setup(scripts: { setup?: unknown; check?: unknown }): TestWorkspace {
  const ws = makeWorkspace({ scripts });
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace, ctx = ws.ctx): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

async function startOne(engine: RunEngine, scenario = 'ok'): Promise<Run> {
  const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: scenario }] });
  return run;
}

const settled = (engine: RunEngine, id: string) =>
  waitFor(() => {
    const run = finished(engine.store.get(id));
    return run && (!run.check || run.check.finishedAt !== null) ? run : undefined;
  }, `run ${id} to be checked`);

const worktreeStatus = (run: Run) =>
  execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: run.worktreePath!, encoding: 'utf8' });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function junkCheck(fileNames: string[], folder: string, repo: string): string[] {
  return node(
    [
      "const fs = require('node:fs')",
      "const { execFileSync } = require('node:child_process')",
      "const git = ['-c', 'user.name=C', '-c', 'user.email=c@example.com', '-c', 'commit.gpgsign=false']",
      ...fileNames.map((name) => `fs.writeFileSync(${JSON.stringify(name)}, 'junk')`),
      `fs.mkdirSync(${JSON.stringify(folder)}, { recursive: true })`,
      `fs.writeFileSync(${JSON.stringify(`${folder}/x.txt`)}, 'x')`,
      `fs.mkdirSync(${JSON.stringify(repo)}, { recursive: true })`,
      `execFileSync('git', ['init', '-q'], { cwd: ${JSON.stringify(repo)} })`,
      `fs.writeFileSync(${JSON.stringify(`${repo}/a.txt`)}, 'a')`,
      `execFileSync('git', git.concat(['add', '-A']), { cwd: ${JSON.stringify(repo)} })`,
      `execFileSync('git', git.concat(['commit', '-q', '-m', 'fixture']), { cwd: ${JSON.stringify(repo)} })`,
      "process.stdout.write('checked')",
    ].join(';')
  );
}

function stubbornCheck(tag: string, interval: number): string[] {
  return node(
    [
      "process.on('SIGTERM', () => {})",
      "const fs = require('node:fs')",
      `setInterval(() => fs.appendFileSync(${JSON.stringify(`${tag}.txt`)}, 'x'), ${interval})`,
    ].join(';')
  );
}

function leftRecord(id: string, check: Run['check']): Run {
  const at = '2026-01-01T00:00:00.000Z';
  return {
    id,
    sectionRef: '01-intro#goals',
    sectionTitle: 'Goals',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'fake',
    agentLabel: 'Fake agent',
    agentVersion: null,
    model: 'ok',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: 'session-1',
    parentRunId: null,
    revision: 'rev-a',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
    createdAt: at,
    startedAt: at,
    agentExitedAt: at,
    finishedAt: at,
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, costIsEstimate: false, turns: 1, reasoningTokens: null, complete: true, byModel: {} },
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
    check,
  } as Run;
}

describe('let the workspace go only once commands are gone, stop what a dead server left, and undo a check fully (7a5d74f)', () => {
  it('undoes every shape of change a check made, a repository it built inside the worktree included', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}\.txt$/), { minLength: 0, maxLength: 3 }),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
        async (files, folder, repo) => {
          const ws = setup({ check: junkCheck(files, folder, repo) });
          const engine = await engineOf(ws);
          const run = await startOne(engine);
          const end = await settled(engine, run.id);
          expect(end.check).toMatchObject({ passed: true, error: null });
          expect(worktreeStatus(end)).toBe('');
          for (const path of [...files, folder, repo]) expect(existsSync(join(end.worktreePath!, path)), path).toBe(false);
        }
      ),
      { numRuns: 2 }
    );
  }, 60_000);

  it('keeps a running command’s pid where a server that starts after a dead one can find it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), fc.integer({ min: 10, max: 40 }), async (tag, interval) => {
        const ws = setup({});
        const marker = join(ws.log, `seen-${tag}.json`);
        const recipe = node(
          [
            "const fs = require('node:fs')",
            `const file = ${JSON.stringify(ws.ctx.stateDir)} + '/' + process.env.SAKUBAN_RUN_ID + '.script.json'`,
            'const until = Date.now() + 3000',
            'let seen = false',
            `while (!seen && Date.now() < until) { seen = fs.existsSync(file); if (!seen) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${interval}) }`,
            'let kind = null',
            'try { kind = JSON.parse(fs.readFileSync(file, "utf8")).kind } catch {}',
            `fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ seen, kind }))`,
          ].join(';')
        );
        const scripts = JSON.parse(readFileSync(join(ws.home, 'config.json'), 'utf8'));
        scripts.workspaces = { [ws.root]: { check: recipe } };
        writeFileSync(join(ws.home, 'config.json'), JSON.stringify(scripts));

        const engine = await engineOf(ws, ws.newContext());
        const run = await startOne(engine);
        await settled(engine, run.id);
        expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ seen: true, kind: 'check' });
        expect(existsSync(join(ws.ctx.stateDir, `${run.id}.script.json`))).toBe(false);
      }),
      { numRuns: 2 }
    );
  }, 60_000);

  it('stops a running check with the server, and lets the workspace go only once nothing of it writes any more', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), fc.integer({ min: 10, max: 40 }), async (tag, interval) => {
        const ws = setup({ check: stubbornCheck(tag, interval) });
        const first = await engineOf(ws);
        const run = await startOne(first);
        const late = join(run.worktreePath!, `${tag}.txt`);
        await waitFor(() => existsSync(late) && statSync(late).size > 0, 'the check to start writing');

        await first.close();
        const size = existsSync(late) ? statSync(late).size : 0;
        await new Promise((resolve) => setTimeout(resolve, interval * 4 + 60));
        expect(existsSync(late) ? statSync(late).size : 0).toBe(size);

        const second = await engineOf(ws, ws.newContext());
        expect((await second.availability()).available).toBe(true);
      }),
      { numRuns: 2 }
    );
  }, 60_000);
});

describe('wait for a check’s cleanup before letting the workspace go, stop a group whose leader is gone, and keep a limit a subagent works past (2e88a8d)', () => {
  it('lets the workspace go only once a check’s changes are undone and its result is recorded', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), async (name) => {
        const check = node(
          ["process.on('SIGTERM', () => {})", `require('node:fs').writeFileSync(${JSON.stringify(`${name}.txt`)}, 'junk')`, 'setInterval(() => {}, 1000)'].join(';')
        );
        const ws = setup({ check });
        const first = await engineOf(ws);
        const run = await startOne(first);
        await waitFor(() => existsSync(join(run.worktreePath!, `${name}.txt`)), 'the check to write its junk');

        await first.close();
        const end = first.store.get(run.id)!;
        expect(end.check).toMatchObject({ passed: false, error: 'Sakuban stopped while it was running' });
        expect(end.check!.finishedAt).not.toBeNull();
        expect(existsSync(join(run.worktreePath!, `${name}.txt`))).toBe(false);
        expect(worktreeStatus(end)).toBe('');
      }),
      { numRuns: 2 }
    );
  }, 60_000);

  it('stops what a dead server left in a group whose leader has already exited, whatever the group is still doing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), fc.integer({ min: 10, max: 40 }), async (tag, interval) => {
        for (const ignoreTerm of [false, true]) {
          const ws = setup({});
          const id = `20260101-${String(sequence++).padStart(9, '0')}-abcdef`;
          const writes = join(ws.log, `${tag}-writes.txt`);
          const ready = join(ws.log, `${tag}-child.json`);
          const child = [
            ignoreTerm ? "process.on('SIGTERM', () => {})" : '',
            `setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(writes)}, 'x'), ${interval})`,
          ].join(';');
          const leader = [
            "const { spawn } = require('node:child_process')",
            "const fs = require('node:fs')",
            `const made = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' })`,
            'made.unref()',
            `fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify(made.pid))`,
            'process.exit(0)',
          ].join(';');
          const leaderProc = spawn(process.execPath, ['-e', leader], { detached: true, stdio: 'ignore' });
          cleanups.push(() => {
            try {
              process.kill(-leaderProc.pid!, 'SIGKILL');
            } catch {}
          });
          const childPid = await waitFor(() => {
            try {
              return JSON.parse(readFileSync(ready, 'utf8')) as number;
            } catch {
              return undefined;
            }
          }, 'the leader to start its child and write its id');
          await waitFor(() => !alive(leaderProc.pid!), 'the leader to exit');
          expect(alive(childPid)).toBe(true);

          mkdirSync(join(ws.ctx.dataDir, 'runs'), { recursive: true });
          mkdirSync(ws.ctx.stateDir, { recursive: true });
          writeFileSync(join(ws.ctx.stateDir, `${id}.run`), '');
          writeFileSync(
            join(ws.ctx.stateDir, `${id}.script.json`),
            JSON.stringify({ kind: 'check', pid: leaderProc.pid, startTime: null })
          );
          writeFileSync(
            join(ws.ctx.dataDir, 'runs', `${id}.json`),
            JSON.stringify(leftRecord(id, { command: [process.execPath, '-e', leader], startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, signal: null, passed: false, error: null, outputTail: '' }))
          );

          const engine = await engineOf(ws);
          await waitFor(() => !alive(childPid), 'the group the dead server left to be stopped');
          expect(engine.store.get(id)?.check).toMatchObject({ passed: false, error: 'Sakuban stopped while it was running' });
          expect(existsSync(join(ws.ctx.stateDir, `${id}.script.json`))).toBe(false);
        }
      }),
      { numRuns: 1 }
    );
  }, 60_000);
});
