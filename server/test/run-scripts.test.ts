// @vitest-environment node
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types.ts';
import { createRunEngine, type RunEngine } from '../runs/engine.ts';
import { FIXTURES, INTRO, OTHER, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

const OPTIONS = { pollMs: 40, killGraceMs: 800 };

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) {
    try {
      cleanup();
    } catch {
      // Best effort.
    }
  }
  cleanups = [];
});

/** A command that runs this Node with a script. */
const node = (code: string) => [process.execPath, '-e', code];
/** Writes `deps/<name>`, a folder the workspace ignores, as installing dependencies would. */
const install = (name: string) => node(`const fs=require('fs');fs.mkdirSync('deps',{recursive:true});fs.appendFileSync('deps/${name}','x');console.log('installed')`);
const forever = node('setInterval(() => {}, 1000)');

const FILES = { 'spec/01-intro.md': INTRO, 'spec/02-other.md': OTHER, 'src/app.txt': 'app\n', '.gitignore': 'deps/\n' };

function setup(scripts: { setup?: unknown; check?: unknown }, maxParallelRuns?: number): TestWorkspace {
  const ws = makeWorkspace({ files: FILES, scripts, maxParallelRuns });
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace, ctx = ws.ctx): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

async function startOne(engine: RunEngine, scenario: string, agentId = 'fake'): Promise<Run> {
  const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId, model: scenario }] });
  return run;
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);
/** Until the run's check, if it has one, has a result too. */
const settled = (engine: RunEngine, id: string) =>
  waitFor(() => {
    const run = finished(engine.store.get(id));
    return run && (!run.check || run.check.finishedAt !== null) ? run : undefined;
  }, `run ${id} to be checked`);
const agentStarted = (ws: TestWorkspace, run: Run) => existsSync(join(ws.log, `${run.id}.stdin.txt`));
const worktreeStatus = (run: Run) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: run.worktreePath!, encoding: 'utf8' });

describe('the setup command', () => {
  it('runs in the worktree before the agent, and its result is kept with the run', async () => {
    const ws = setup({ setup: install('installed') });
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    const end = await done(engine, run.id);
    expect(end.status).toBe('succeeded');
    expect(end.setup).toMatchObject({ passed: true, exitCode: 0, error: null, command: install('installed') });
    expect(end.setup!.outputTail).toContain('installed');
    expect(Date.parse(end.setup!.finishedAt!)).toBeLessThanOrEqual(Date.parse(end.startedAt!));
    expect(readFileSync(join(end.worktreePath!, 'deps/installed'), 'utf8')).toBe('x');
    expect(readFileSync(engine.store.paths(run.id).setupLog, 'utf8')).toContain('installed');
    // What it installed is ignored, so it is not part of the run's changes.
    expect(end.outcome!.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
  });

  it('that fails ends the run as setup failed without starting its agent, and frees the slot', async () => {
    const ws = setup({ setup: node('console.error("no network"); process.exit(4)') }, 1);
    const engine = await engineOf(ws);
    const [a, b] = await engine.start({
      sectionRef: '01-intro#goals',
      scope: 'slice',
      targets: [
        { agentId: 'fake', model: 'ok' },
        { agentId: 'fake', model: 'ok' },
      ],
    });
    const first = await done(engine, a.id);
    expect(first).toMatchObject({ status: 'failed', endReason: 'setup-failed', startedAt: null });
    expect(first.setup).toMatchObject({ passed: false, exitCode: 4 });
    expect(first.setup!.outputTail).toContain('no network');
    expect(first.error).toMatch(/Setup failed/);
    expect(agentStarted(ws, first)).toBe(false);
    expect((await done(engine, b.id)).endReason).toBe('setup-failed');
  });

  it('is stopped by a cancel, and the agent never starts', async () => {
    const ws = setup({ setup: forever });
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    await waitFor(() => engine.store.get(run.id)?.setup?.startedAt, 'the setup command to start');
    const answer = await engine.cancel(run.id);
    expect(answer).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    expect(answer.setup).toMatchObject({ passed: false, error: 'Stopped' });
    expect(answer.setup!.finishedAt).not.toBeNull();
    expect(agentStarted(ws, run)).toBe(false);
  });

  it('does not run again for a continuation, whose worktree is already set up', async () => {
    const ws = setup({ setup: install('count') });
    cleanups.push(installFakeClaude());
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'haiku', 'claude');
    await done(engine, run.id);
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature that also logs.'));
    const next = await engine.cont(run.id);
    const end = await done(engine, next.id);
    expect(end.status).toBe('succeeded');
    expect(end.setup).toBeNull();
    expect(readFileSync(join(run.worktreePath!, 'deps/count'), 'utf8')).toBe('x');
  });
});

describe('the check command', () => {
  /** Changes a tracked file, adds an untracked one and an ignored one, then exits with `code`. */
  const meddle = (code: number) =>
    node(
      `const fs=require('fs');fs.appendFileSync('src/app.txt','changed\\n');fs.writeFileSync('junk.txt','x');fs.mkdirSync('deps',{recursive:true});fs.writeFileSync('deps/cache','x');console.log('3 passed');process.exit(${code})`
    );

  it('runs after an agent that succeeded, is kept with the run, and what it changed is undone', async () => {
    const ws = setup({ check: meddle(0) });
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    const end = await settled(engine, run.id);
    expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed' });
    expect(end.check).toMatchObject({ passed: true, exitCode: 0, error: null });
    expect(end.check!.outputTail).toContain('3 passed');
    expect(Date.parse(end.agentExitedAt!)).toBeLessThanOrEqual(Date.parse(end.check!.startedAt));
    expect(worktreeStatus(end)).toBe('');
    expect(readFileSync(join(end.worktreePath!, 'src/app.txt'), 'utf8')).toBe('app\n');
    expect(existsSync(join(end.worktreePath!, 'deps/cache'))).toBe(true); // ignored files stay
    expect(end.outcome!.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
  });

  it('that fails does not change how the run ended', async () => {
    const ws = setup({ check: meddle(2) });
    const engine = await engineOf(ws);
    const end = await settled(engine, (await startOne(engine, 'ok')).id);
    expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed', error: null });
    expect(end.check).toMatchObject({ passed: false, exitCode: 2 });
    expect(worktreeStatus(end)).toBe('');
  });

  it('does not run after an agent that failed', async () => {
    const ws = setup({ check: meddle(0) });
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'fail')).id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(engine.store.get(end.id)!.check ?? null).toBeNull();
  });

  it('keeps the worktree while it runs, and is stopped by a cancel that leaves the ending alone', async () => {
    const ws = setup({ check: forever });
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    await waitFor(() => engine.store.get(run.id)?.check?.startedAt, 'the check to start');
    expect(engine.store.get(run.id)!.status).toBe('succeeded');
    await expect(engine.deleteRun(run.id)).rejects.toMatchObject({ status: 409 });
    await expect(engine.removeWorktree(run.id)).rejects.toMatchObject({ status: 409 });

    await engine.cancel(run.id);
    const end = await settled(engine, run.id);
    expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed' });
    expect(end.check).toMatchObject({ passed: false, error: 'Stopped' });
    await engine.deleteRun(run.id);
  });

  it('left running by a server that stopped is recorded as interrupted by the next one', async () => {
    const ws = setup({ check: node(`require('fs').writeFileSync('junk.txt','x');setInterval(() => {}, 1000)`) });
    const first = await engineOf(ws);
    const run = await startOne(first, 'ok');
    await waitFor(() => first.store.get(run.id)?.check?.startedAt && existsSync(join(run.worktreePath!, 'junk.txt')), 'the check to start');
    await first.close(); // the workspace is let go once the check is gone

    const second = await engineOf(ws, ws.newContext());
    const end = second.store.get(run.id)!;
    expect(end.status).toBe('succeeded');
    expect(end.check).toMatchObject({ passed: false, error: 'Sakuban stopped while it was running' });
    expect(end.check!.finishedAt).not.toBeNull();
    expect(worktreeStatus(end)).toBe('');
  });

  /** A check that ignores being asked to stop and writes `late.txt` until it is killed. */
  const stubborn = node(`process.on('SIGTERM',()=>{});setInterval(()=>require('fs').appendFileSync('late.txt','x'),30)`);
  const size = (file: string) => (existsSync(file) ? statSync(file).size : 0);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('stops with a closing server, which lets the workspace go only once the check is gone', async () => {
    const ws = setup({ check: stubborn });
    const first = await engineOf(ws);
    const run = await startOne(first, 'ok');
    const late = join(run.worktreePath!, 'late.txt');
    await waitFor(() => size(late) > 0, 'the check to start writing');

    const closing = first.close();
    const second = await engineOf(ws, ws.newContext());
    expect((await second.availability()).available).toBe(false); // the first still holds the workspace
    await closing;
    const settledSize = size(late);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(size(late)).toBe(settledSize); // nothing writes any more

    expect((await second.availability()).available).toBe(true);
    const end = second.store.get(run.id)!;
    expect(end.check).toMatchObject({ passed: false, error: 'Sakuban stopped while it was running' });
    expect(worktreeStatus(end)).toBe('');
    expect(existsSync(second.store.paths(run.id).scriptProc)).toBe(false);
  });

  it('left behind by a server that died is stopped by the next one before it tidies the worktree', async () => {
    const ws = setup({ check: stubborn });
    const host = spawn(process.execPath, ['--import', 'tsx', join(FIXTURES, 'engine-host.ts'), ws.root, ws.home, 'ok'], {
      env: { ...process.env, FAKE_AGENT_LOG: ws.log },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    cleanups.push(() => host.kill('SIGKILL'));
    let output = '';
    host.stdout!.on('data', (chunk) => (output += chunk));
    const id = (await waitFor(() => /ready (\S+)/.exec(output)?.[1], 'the host to run a check', 30_000))!;
    const left = JSON.parse(readFileSync(join(ws.ctx.stateDir, `${id}.script.json`), 'utf8')) as { pid: number };
    host.kill('SIGKILL');
    await new Promise((resolve) => host.once('exit', resolve));
    expect(alive(left.pid)).toBe(true); // the server is gone, its check is not

    const next = await engineOf(ws, ws.newContext());
    expect(alive(left.pid)).toBe(false);
    const end = next.store.get(id)!;
    expect(end.check).toMatchObject({ passed: false, error: 'Sakuban stopped while it was running' });
    const late = join(end.worktreePath!, 'late.txt');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(late)).toBe(false);
    expect(worktreeStatus(end)).toBe('');
  }, 40_000);

  it('removes a repository it made inside the worktree, so a continuation cannot commit it', async () => {
    const git = ['-c', 'user.name=Check', '-c', 'user.email=check@example.com', '-c', 'commit.gpgsign=false'];
    const makeRepo = node(
      `const {execFileSync:x}=require('child_process');const fs=require('fs');fs.mkdirSync('check-fixture');x('git',['init','-q'],{cwd:'check-fixture'});fs.writeFileSync('check-fixture/a.txt','a');x('git',${JSON.stringify(git)}.concat(['-C','check-fixture','add','-A']));x('git',${JSON.stringify(git)}.concat(['-C','check-fixture','commit','-q','-m','fixture']))`
    );
    const ws = setup({ check: makeRepo });
    const engine = await engineOf(ws);
    const end = await settled(engine, (await startOne(engine, 'ok')).id);
    expect(end.check).toMatchObject({ passed: true, error: null });
    expect(existsSync(join(end.worktreePath!, 'check-fixture'))).toBe(false);
    expect(worktreeStatus(end)).toBe('');
  });

  it('closing during its cleanup lets the workspace go only once the worktree is put back', async () => {
    const ws = setup({ check: node(`require('fs').writeFileSync('junk.txt','x')`) });
    const first = await engineOf(ws);
    const engine = first as unknown as { undoCheck: (...args: unknown[]) => Promise<unknown> };
    const undo = engine.undoCheck.bind(first);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered = false;
    engine.undoCheck = async (...args) => {
      entered = true;
      await gate;
      return undo(...args);
    };
    const run = await startOne(first, 'ok');
    await waitFor(() => entered, 'the cleanup to begin');

    let closed = false;
    const closing = first.close().then(() => (closed = true));
    const second = await engineOf(ws, ws.newContext());
    expect((await second.availability()).available).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(closed).toBe(false); // still putting the worktree back
    release();
    await closing;

    expect((await second.availability()).available).toBe(true);
    const end = second.store.get(run.id)!;
    expect(end.check).toMatchObject({ passed: true, error: null }); // it finished, and that was recorded
    expect(worktreeStatus(end)).toBe('');
  });

  it('left behind by a server that died, after its leader exited, is stopped with everything it started', async () => {
    const ws = setup({});
    const ready = join(ws.log, 'child.ready');
    const child = `const fs=require('fs');process.on('SIGTERM',()=>{});fs.writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>fs.appendFileSync('late.txt','x'),20)`;
    const leader = `const fs=require('fs');require('child_process').spawn(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(child)}],{stdio:'ignore'});setInterval(()=>{if(fs.existsSync(${JSON.stringify(ready)}))process.exit(0)},5)`;
    const settings = JSON.parse(readFileSync(join(ws.home, 'config.json'), 'utf8'));
    settings.workspaces = { [ws.root]: { check: node(leader) } };
    writeFileSync(join(ws.home, 'config.json'), JSON.stringify(settings));

    const host = spawn(process.execPath, ['--import', 'tsx', join(FIXTURES, 'engine-host.ts'), ws.root, ws.home, 'ok'], {
      env: { ...process.env, FAKE_AGENT_LOG: ws.log },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let orphan = 0;
    cleanups.push(() => {
      host.kill('SIGKILL');
      if (orphan) process.kill(orphan, 'SIGKILL');
    });
    let output = '';
    host.stdout!.on('data', (chunk) => (output += chunk));
    const id = (await waitFor(() => /ready (\S+)/.exec(output)?.[1], 'the host to run a check', 30_000))!;
    const left = JSON.parse(readFileSync(join(ws.ctx.stateDir, `${id}.script.json`), 'utf8')) as { pid: number };
    await waitFor(() => existsSync(ready), 'the child to start');
    orphan = Number(readFileSync(ready, 'utf8'));
    await waitFor(() => !alive(left.pid), 'the leader to exit');
    host.kill('SIGKILL'); // while its runner waits for the child
    await new Promise((resolve) => host.once('exit', resolve));
    expect(alive(orphan)).toBe(true);

    const next = await engineOf(ws, ws.newContext());
    expect(alive(orphan)).toBe(false);
    const end = next.store.get(id)!;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(existsSync(join(end.worktreePath!, 'late.txt'))).toBe(false);
    expect(worktreeStatus(end)).toBe('');
  }, 40_000);
});
