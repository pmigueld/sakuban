// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildWorkspace, compileContext } from '../../src/core/index.ts';
import type { Run } from '../../src/core/types.ts';
import { listSpecFiles } from '../workspace.ts';
import { createRunEngine, processAlive, type RunEngine } from '../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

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

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

async function engineOf(ws: TestWorkspace, ctx = ws.ctx): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, OPTIONS);
  cleanups.push(() => engine.close());
  return engine;
}

async function startOne(engine: RunEngine, scenario: string, extra: Record<string, unknown> = {}): Promise<Run> {
  const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: scenario }], ...extra });
  return run;
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

/** Kills a run's process group if a test left it running. */
function killLater(engine: RunEngine, id: string) {
  cleanups.push(() => {
    const proc = engine.store.readProc(id);
    if (proc) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
        // Gone.
      }
    }
  });
}

describe('starting runs', () => {
  it('snapshots a dirty specification without touching the author’s index or files', async () => {
    const ws = setup();
    ws.write('spec/01-intro.md', ws.read('spec/01-intro.md').replace('Build a feature.', 'Build a better feature.'));
    ws.write('spec/03-new.md', '# New chapter\n\nUntracked.\n');
    ws.write('src/app.txt', 'app, staged\n');
    ws.git('add', 'src/app.txt');
    const indexBefore = createHash('sha1').update(readFileSync(join(ws.root, '.git/index'))).digest('hex');
    const statusBefore = ws.git('status', '--porcelain');
    const headBefore = ws.git('rev-parse', 'HEAD');

    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');

    expect(createHash('sha1').update(readFileSync(join(ws.root, '.git/index'))).digest('hex')).toBe(indexBefore);
    expect(ws.git('status', '--porcelain')).toBe(statusBefore);
    expect(ws.git('rev-parse', 'HEAD')).toBe(headBefore);
    expect(ws.read('src/app.txt')).toBe('app, staged\n');

    expect(run.startCommit).toBe(headBefore);
    expect(run.startBranch).toBe('main');
    expect(run.baseCommit).not.toBe(headBefore);
    expect(ws.git('rev-parse', `${run.baseCommit}^`)).toBe(headBefore);
    expect(run.branch).toMatch(/^sakuban\/goals-\d{8}-\d{9}-[0-9a-z]{6}$/);
    expect(run.worktreePath!.startsWith(ws.ctx.worktreeDir)).toBe(true);
    expect(run.worktreePath!.startsWith(ws.root)).toBe(false);
    // The worktree sees exactly what the author sees in the specification, and only that.
    expect(readFileSync(join(run.worktreePath!, 'spec/01-intro.md'), 'utf8')).toContain('Build a better feature.');
    expect(existsSync(join(run.worktreePath!, 'spec/03-new.md'))).toBe(true);
    expect(readFileSync(join(run.worktreePath!, 'src/app.txt'), 'utf8')).toBe('app\n');

    const end = await done(engine, run.id);
    expect(end.status).toBe('succeeded');
    expect(end.endReason).toBe('completed');
    expect(end.exitCode).toBe(0);
    // The snapshot is the base, so the diff holds only the agent's work.
    expect(end.outcome!.specFiles).toEqual([]);
    expect(end.outcome!.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
    expect(end.outcome!.summary).toBe('Built the feature. Checked by reading it back.');
    // What the agent read is what was recorded, and it carries the uncommitted text.
    const received = readFileSync(join(ws.log, `${run.id}.stdin.txt`), 'utf8');
    expect(received).toBe(engine.context(run.id).context);
    expect(received).toContain('Build a better feature.');
    expect(readFileSync(join(ws.log, `${run.id}.cwd.txt`), 'utf8')).toBe(realpathSync(run.worktreePath!));
    // The agent must not inherit the server's PWD: an agent that follows $PWD would otherwise work
    // in the folder Sakuban was started from, and commit there, instead of in its worktree.
    const [pwd, oldPwd, initCwd] = readFileSync(join(ws.log, `${run.id}.pwd.txt`), 'utf8').split('\n');
    expect(realpathSync(pwd)).toBe(realpathSync(run.worktreePath!));
    expect(pwd).not.toBe(process.env.PWD);
    expect([oldPwd, initCwd]).toEqual(['', '']);
  });

  it('records usage from the result, not the repeated live events', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'ok')).id);
    expect(end.usage).toMatchObject({
      inputTokens: 55,
      outputTokens: 141,
      cacheReadTokens: 300,
      cacheWriteTokens: 50,
      reasoningTokens: 7,
      costUsd: 0.0125,
      turns: 2,
      complete: true,
      costIsEstimate: true,
    });
    expect(Object.keys(end.usage.byModel).sort()).toEqual(['fake-helper', 'fake-model-1']);
    expect(end.resolvedModel).toBe('fake-model-1');
    expect(end.sessionId).toBe('11111111-1111-4111-8111-111111111111');
    expect(end.command.slice(1)).toEqual([join(import.meta.dirname, 'fixtures', 'fake-agent.mjs'), 'ok']);
    const kinds = engine.events(end.id).map((e) => e.kind);
    expect(kinds).toContain('tool');
    expect(kinds).toContain('tool-result');
    expect(kinds.filter((k) => k === 'text')).toHaveLength(1);
  });

  it('refuses when the specification no longer compiles to the revision the author saw', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const expected = compileContext(buildWorkspace(await listSpecFiles(ws.ctx)), '01-intro#goals', 'slice')!.revision;
    ws.write('spec/01-intro.md', ws.read('spec/01-intro.md').replace('Build a feature.', 'Build something else.'));
    await expect(startOne(engine, 'ok', { expectedRevision: expected })).rejects.toMatchObject({ status: 409 });
    expect(engine.list()).toHaveLength(0);

    const current = compileContext(buildWorkspace(await listSpecFiles(ws.ctx)), '01-intro#goals', 'slice')!.revision;
    const run = await startOne(engine, 'ok', { expectedRevision: current });
    expect(run.revision).toBe(current);
    await done(engine, run.id);
  });

  it('starts two requests at once, each with its own branch and worktree', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const [a, b] = await Promise.all([startOne(engine, 'ok'), startOne(engine, 'ok')]);
    expect(a.branch).not.toBe(b.branch);
    expect(a.worktreePath).not.toBe(b.worktreePath);
    const [endA, endB] = await Promise.all([done(engine, a.id), done(engine, b.id)]);
    expect([endA.status, endB.status]).toEqual(['succeeded', 'succeeded']);
    expect(ws.git('branch', '--list', 'sakuban/*').split('\n')).toHaveLength(2);
  });

  it('only waits the agent for a free slot; the worktree is made at once', async () => {
    const ws = setup({ maxParallelRuns: 1 });
    const engine = await engineOf(ws);
    const runs = await engine.start({
      sectionRef: '01-intro#goals',
      scope: 'chain',
      targets: [
        { agentId: 'fake', model: 'sleep-short' },
        { agentId: 'fake', model: 'ok' },
      ],
    });
    expect(runs.every((r) => existsSync(r.worktreePath!))).toBe(true);
    expect(runs[0].revision).toBe(runs[1].revision);
    await waitFor(() => engine.store.get(runs[0].id)!.status === 'running', 'first run to start');
    expect(engine.store.get(runs[1].id)!.status).toBe('queued');
    expect((await done(engine, runs[1].id)).status).toBe('succeeded');
    expect(Date.parse(engine.store.get(runs[1].id)!.startedAt!)).toBeGreaterThanOrEqual(Date.parse(engine.store.get(runs[0].id)!.finishedAt!));
  });

  it('commits leftovers as Sakuban with trailers and reports spec edits as proposals', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'spec')).id);
    expect(end.status).toBe('succeeded');
    expect(end.outcome!.specFiles.map((f) => f.path)).toEqual(['spec/01-intro.md']);
    expect(end.outcome!.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
    expect(end.outcome!.added).toBe(3); // two lines of feature, one of notes; the spec edit is not counted
    expect(end.outcome!.commits.map((c) => c.subject)).toEqual(['Sakuban: work Fake agent left uncommitted', 'Add feature']);
    const message = ws.git('log', '-1', '--format=%B', end.outcome!.headCommit!);
    expect(message).toContain(`Sakuban-Run: ${end.id}`);
    expect(message).toContain('Sakuban-Section: 01-intro#goals');
    expect(message).toContain(`Sakuban-Revision: ${end.revision}`);
    expect(message).toContain('Sakuban-Model: fake-model-1');
    expect(ws.git('status', '--porcelain', '--untracked-files=all').trim()).toBe('');

    const codeDiff = await engine.diff(end.id, { scope: 'code' });
    expect(codeDiff.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
    expect(codeDiff.diff).not.toContain('spec/01-intro.md');
    const specDiff = await engine.diff(end.id, { scope: 'spec' });
    expect(specDiff.files.map((f) => f.path)).toEqual(['spec/01-intro.md']);
    expect(specDiff.diff).toContain('+A proposed clarification.');
    const one = await engine.diff(end.id, { path: 'src/feature.txt' });
    expect(one.files.map((f) => f.path)).toEqual(['src/feature.txt']);
    expect((await engine.diff(end.id, { path: 'src/feature.txt', scope: 'spec' })).files).toEqual([]);
  });

  it('marks a failing agent as failed with its own message', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'fail')).id);
    expect(end).toMatchObject({ status: 'failed', endReason: 'agent-error', exitCode: 1, error: 'error_during_execution' });
  });
});

describe('stopping runs', () => {
  it('cancels a running agent and keeps what it wrote', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'sleep');
    killLater(engine, run.id);
    await waitFor(() => existsSync(join(run.worktreePath!, 'partial.txt')), 'the agent to write');
    const pid = engine.store.readProc(run.id)!.pid;
    const after = await engine.cancel(run.id);
    expect(after).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    expect(processAlive(pid, null)).toBe(false);
    expect(after.outcome!.files.map((f) => f.path)).toEqual(['partial.txt']);
  });

  it('cancels a queued run without starting it', async () => {
    const ws = setup({ maxParallelRuns: 1 });
    const engine = await engineOf(ws);
    const [first, second] = await engine.start({
      sectionRef: '01-intro#goals',
      scope: 'slice',
      targets: [
        { agentId: 'fake', model: 'sleep' },
        { agentId: 'fake', model: 'ok' },
      ],
    });
    killLater(engine, first.id);
    expect((await engine.cancel(second.id)).status).toBe('cancelled');
    expect(existsSync(join(ws.log, `${second.id}.stdin.txt`))).toBe(false);
    await engine.cancel(first.id);
  });

  it('stops a run that exceeds the time limit', async () => {
    const ws = setup({ runTimeoutMinutes: 0.02 });
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'sleep');
    killLater(engine, run.id);
    const end = await done(engine, run.id);
    expect(end).toMatchObject({ status: 'failed', endReason: 'timeout' });
  });
});

describe('restarts', () => {
  it('finalises a run whose process died while the server was down', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = await startOne(first, 'sleep');
    killLater(first, run.id);
    await waitFor(() => first.store.get(run.id)!.status === 'running' && existsSync(join(run.worktreePath!, 'partial.txt')), 'the agent to start');
    const pid = first.store.readProc(run.id)!.pid;
    first.close();
    process.kill(-pid, 'SIGKILL');
    await waitFor(() => !processAlive(pid, null), 'the agent to die');

    const second = await engineOf(ws, ws.newContext());
    const end = second.store.get(run.id)!;
    expect(end).toMatchObject({ status: 'failed', endReason: 'interrupted' });
    expect(end.outcome!.files.map((f) => f.path)).toEqual(['partial.txt']);
  });

  it('follows a run again when its process outlived the server', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = await startOne(first, 'sleep-short');
    await waitFor(() => first.store.get(run.id)!.status === 'running', 'the agent to start');
    first.close();

    const second = await engineOf(ws, ws.newContext());
    expect(second.store.get(run.id)!.status).toBe('running');
    const end = await done(second, run.id);
    expect(end).toMatchObject({ status: 'succeeded', endReason: 'completed', exitCode: 0 });
    expect(end.usage.complete).toBe(true);
    expect(second.events(run.id).some((e) => e.text.includes('following this run again'))).toBe(true);
  });

  it('a second server on the same workspace leaves the first one’s runs alone', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = await startOne(first, 'sleep');
    killLater(first, run.id);
    await waitFor(() => first.store.get(run.id)!.status === 'running', 'the agent to start');

    const second = await engineOf(ws, ws.newContext());
    expect(second.isOwner).toBe(false);
    const availability = await second.availability();
    expect(availability.available).toBe(false);
    expect(availability.reason).toMatch(/Another Sakuban server/);
    expect(second.list().find((r) => r.id === run.id)!.status).toBe('running');
    await expect(second.cancel(run.id)).rejects.toMatchObject({ status: 409 });

    await first.cancel(run.id);
    first.close();
    expect((await second.availability()).available).toBe(true);
  });
});

describe('availability', () => {
  it('explains why runs cannot start', async () => {
    const ws = setup({ noCommit: true });
    const engine = await engineOf(ws);
    expect(await engine.availability()).toEqual({ available: false, reason: expect.stringMatching(/no commits yet/) });
    await expect(startOne(engine, 'ok')).rejects.toMatchObject({ status: 409 });
  });
});
