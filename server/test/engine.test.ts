import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { buildWorkspace, compileContext, listProposals } from '../../src/core/index.ts';
import type { Run } from '../../src/core/types.ts';
import { listSpecFiles } from '../workspace.ts';
import { createRunEngine, processAlive, processStartTime, type RunEngine } from '../runs/engine.ts';
import { newRunId, recordProblem } from '../runs/store.ts';
import { FAKE_AGENT, INTRO, finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 800 };

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) {
    try {
      cleanup();
    } catch {}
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

function killLater(engine: RunEngine, id: string) {
  cleanups.push(() => {
    const proc = engine.store.readProc(id);
    if (proc) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {}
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
    expect(readFileSync(join(run.worktreePath!, 'spec/01-intro.md'), 'utf8')).toContain('Build a better feature.');
    expect(existsSync(join(run.worktreePath!, 'spec/03-new.md'))).toBe(true);
    expect(readFileSync(join(run.worktreePath!, 'src/app.txt'), 'utf8')).toBe('app\n');

    const end = await done(engine, run.id);
    expect(end.status).toBe('succeeded');
    expect(end.endReason).toBe('completed');
    expect(end.exitCode).toBe(0);
    expect(end.outcome!.specFiles).toEqual([]);
    expect(end.outcome!.files.map((f) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
    expect(end.outcome!.summary).toBe('Built the feature. Checked by reading it back.');
    const received = readFileSync(join(ws.log, `${run.id}.stdin.txt`), 'utf8');
    expect(received).toBe(engine.context(run.id).context);
    expect(received).toContain('Build a better feature.');
    expect(readFileSync(join(ws.log, `${run.id}.cwd.txt`), 'utf8')).toBe(realpathSync(run.worktreePath!));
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

  it('never starts a run before its worktree is ready, however many are asked for at once', async () => {
    const ws = setup({ maxParallelRuns: 4 });
    const engine = await engineOf(ws);
    const many = Array.from({ length: 6 }, () => ({ agentId: 'fake', model: 'ok' }));
    const [one, six] = await Promise.all([startOne(engine, 'ok'), engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: many })]);
    const ends = await Promise.all([one, ...six].map((r) => done(engine, r.id)));
    expect(ends.map((r) => r.error)).toEqual(Array(7).fill(null));
    expect(ends.every((r) => r.status === 'succeeded')).toBe(true);
  });

  it('writes its own start time into the workspace lock, so a later process with the same id is not taken for it', async () => {
    const ws = setup();
    await engineOf(ws);
    const lock = JSON.parse(readFileSync(join(ws.ctx.dataDir, 'server.lock'), 'utf8')) as { pid: number; startTime: string | null };
    expect(lock.pid).toBe(process.pid);
    expect(lock.startTime).toBe(processStartTime(process.pid));
    expect(lock.startTime).not.toBeNull();
    expect(processAlive(lock.pid, 'Thu Jan  1 00:00:00 1970')).toBe(false);
  });

  it('keeps everything an agent wrote before the engine looked at it, and ends its run', async () => {
    const ws = setup({
      agents: {
        quick: { label: 'Quick agent', command: ['/bin/sh', '-c', 'echo hello-from-a-quick-agent; exit 0'], prompt: 'stdin', parser: 'text' },
        failing: { label: 'Failing agent', command: ['/bin/sh', '-c', 'echo goodbye-from-a-quick-agent; exit 3'], prompt: 'stdin', parser: 'text' },
      },
    });
    const quickWrapper = [
      '/bin/sh',
      '-c',
      'exit_file="$1"; shift; "$@"; code=$?; printf \'{"code":%d,"signal":null}\' "$code" > "$exit_file.tmp"; mv "$exit_file.tmp" "$exit_file"; exit "$code"',
      'sakuban-wrapper',
    ];
    const engine = await createRunEngine(ws.ctx, { ...OPTIONS, wrapper: quickWrapper });
    cleanups.push(() => engine.close());
    const runs = await engine.start({
      sectionRef: '01-intro#goals',
      scope: 'slice',
      targets: [{ agentId: 'quick' }, { agentId: 'failing' }, { agentId: 'quick' }],
    });
    const ends = await Promise.all(runs.map((run) => done(engine, run.id)));
    expect(ends.map((run) => run.status)).toEqual(['succeeded', 'failed', 'succeeded']);
    const said = runs.map((run) => engine.events(run.id).map((event) => event.text).join('\n'));
    expect(said[0]).toContain('hello-from-a-quick-agent');
    expect(said[1]).toContain('goodbye-from-a-quick-agent');
    expect(said[2]).toContain('hello-from-a-quick-agent');
  });

  it('gives the slot of a run that could not start to the next one', async () => {
    const ws = setup({
      maxParallelRuns: 1,
      agents: {
        fake: { label: 'Fake agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'claude-stream-json', models: ['ok'] },
        needy: { label: 'Needy agent', command: [process.execPath, FAKE_AGENT, '{model}'], prompt: 'stdin', parser: 'text' },
      },
    });
    const engine = await engineOf(ws);
    const runs = await engine.start({
      sectionRef: '01-intro#goals',
      scope: 'slice',
      targets: [{ agentId: 'needy' }, { agentId: 'fake', model: 'ok' }],
    });
    expect(await done(engine, runs[0].id)).toMatchObject({ status: 'failed', endReason: 'spawn-failed' });
    expect((await done(engine, runs[1].id)).status).toBe('succeeded');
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
    expect(end.outcome!.added).toBe(3);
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

  it('compares finished results directly in the requested direction and scope', async () => {
    const engine = await engineOf(setup());
    const from = await done(engine, (await startOne(engine, 'ok')).id);
    const to = await startOne(engine, 'spec');
    await expect(engine.diff(from.id, { against: to.id })).rejects.toMatchObject({ status: 409 });
    await expect(engine.diff(to.id, { against: from.id })).rejects.toMatchObject({ status: 409 });
    await done(engine, to.id);
    await expect(engine.diff(to.id, { against: newRunId() })).rejects.toMatchObject({ status: 404 });
    const against = from.id;
    const code = await engine.diff(to.id, { against, scope: 'code' });
    expect(code.files.map((file) => file.path)).toEqual(['src/feature.txt']);
    expect(code.diff).toContain(`-feature for ${from.id}`);
    expect(code.diff).toContain(`+feature for ${to.id}`);
    expect((await engine.diff(to.id, { against, scope: 'spec' })).diff).toContain('+A proposed clarification.');
    const empty = { diff: '', files: [] };
    expect(await engine.diff(to.id, { against, path: 'notes.txt' })).toEqual(empty);
    expect(await engine.diff(to.id, { against, path: 'spec/01-intro.md', scope: 'code' })).toEqual(empty);
    expect(await engine.diff(to.id, { against: to.id })).toEqual(empty);
  });

  it('refuses direct comparisons when either result is missing', async () => {
    const engine = await engineOf(setup());
    const run = await done(engine, (await startOne(engine, 'ok')).id);
    const missing = { ...run, id: newRunId(), branch: null, outcome: null, status: 'failed' as const };
    engine.store.save(missing);
    const error = { status: 409, message: 'One of these runs has no result to compare.' };
    await expect(engine.diff(run.id, { against: missing.id })).rejects.toMatchObject(error);
    await expect(engine.diff(missing.id, { against: run.id })).rejects.toMatchObject(error);
    expect(await engine.diff(missing.id, {})).toEqual({ diff: '', files: [] });
  });

  it('marks a failing agent as failed with its own message', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'fail')).id);
    expect(end).toMatchObject({ status: 'failed', endReason: 'agent-error', exitCode: 1, error: 'error_during_execution' });
  });

  it('keeps when the agent exited apart from when Sakuban finished recording the run', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    const end = await done(engine, run.id);
    const exit = JSON.parse(readFileSync(engine.store.paths(run.id).exit, 'utf8'));
    expect(end.agentExitedAt).toBe(exit.at);
    expect(Date.parse(end.startedAt!)).toBeLessThanOrEqual(Date.parse(end.agentExitedAt!));
    expect(Date.parse(end.agentExitedAt!)).toBeLessThanOrEqual(Date.parse(end.finishedAt!));
  });

  it('fails an agent killed in the middle of its output, keeping what it wrote and when it died', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'die');
    const end = await done(engine, run.id);
    expect(end).toMatchObject({ status: 'failed', endReason: 'agent-error', resetsAt: null });
    expect(end.error).toMatch(/signal SIGKILL/);
    expect(end.agentExitedAt).toEqual(expect.any(String));
    expect(end.outcome!.files.map((f) => f.path)).toEqual(['partial.txt']);
    expect(engine.events(run.id).some((e) => e.kind === 'text' && e.text === 'Working on it.')).toBe(true);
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

describe('deleting runs', () => {
  it('removes the worktree folder when git cannot be run at all', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const run = await startOne(engine, 'ok');
    await done(engine, run.id);

    const path = process.env.PATH;
    process.env.PATH = join(process.cwd(), '.no-programs-here');
    try {
      await expect(engine.deleteRun(run.id)).resolves.toEqual({ ok: true });
    } finally {
      process.env.PATH = path;
    }
    expect(engine.store.get(run.id)).toBeUndefined();
    expect(existsSync(run.worktreePath!)).toBe(false);
  }, 30_000);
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
    expect(Date.parse(end.agentExitedAt!)).toBeLessThanOrEqual(Date.parse(end.finishedAt!));
  });

  it('measures a run that ended while the server was down to when it ended, not to when the server came back', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = await startOne(first, 'sleep');
    killLater(first, run.id);
    await waitFor(() => first.store.get(run.id)!.status === 'running' && existsSync(join(run.worktreePath!, 'partial.txt')), 'the agent to start');
    const pid = first.store.readProc(run.id)!.pid;
    first.close();
    process.kill(-pid, 'SIGTERM');
    await waitFor(() => existsSync(first.store.paths(run.id).exit), 'the wrapper to record the exit');
    const exitedBy = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const second = await engineOf(ws, ws.newContext());
    const end = await done(second, run.id);
    expect(Date.parse(end.agentExitedAt!)).toBeLessThanOrEqual(exitedBy);
    expect(Date.parse(end.finishedAt!) - Date.parse(end.agentExitedAt!)).toBeGreaterThanOrEqual(1000);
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

describe('adopting a run’s work', () => {
  it('applies the code to the author’s checkout, staged, and leaves the specification alone', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'spec')).id);

    const result = await engine.applyCode(end.id);
    expect(result).toMatchObject({ files: 2, branch: 'main' });
    expect(result.run).toMatchObject({ verdict: 'adopted', appliedAt: expect.any(String) });
    expect(ws.git('status', '--porcelain', '--untracked-files=all').split('\n').sort()).toEqual(['A  notes.txt', 'A  src/feature.txt']);
    expect(ws.read('src/feature.txt')).toBe(ws.git('show', `${end.outcome!.headCommit}:src/feature.txt`) + '\n');
    expect(ws.read('spec/01-intro.md')).toBe(INTRO);
    expect(end.startCommit).toBe(ws.git('rev-parse', 'HEAD'));

    await expect(engine.applyCode(end.id)).rejects.toMatchObject({ status: 409 });
    expect(ws.git('status', '--porcelain', '--untracked-files=all').split('\n').sort()).toEqual(['A  notes.txt', 'A  src/feature.txt']);
  });

  it('changes nothing at all when one file does not apply to the checkout as it stands', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'spec')).id);
    ws.write('src/feature.txt', 'mine, in the way\n');
    const before = ws.git('status', '--porcelain', '--untracked-files=all');

    await expect(engine.applyCode(end.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/nothing was changed/) });
    expect(ws.git('status', '--porcelain', '--untracked-files=all')).toBe(before);
    expect(ws.read('src/feature.txt')).toBe('mine, in the way\n');
    expect(existsSync(join(ws.root, 'notes.txt'))).toBe(false);
    expect(engine.store.get(end.id)).toMatchObject({ verdict: null });
    expect(engine.store.get(end.id)!.appliedAt).toBeUndefined();
  });

  it('gives each changed chapter as the run found it and left it, and remembers what the author decided', async () => {
    const ws = setup();
    const engine = await engineOf(ws);
    const end = await done(engine, (await startOne(engine, 'spec')).id);

    const { files } = await engine.proposals(end.id);
    expect(files).toEqual([{ path: '01-intro.md', base: INTRO, proposed: `${INTRO}\nA proposed clarification.\n` }]);
    const { proposals, beyond } = listProposals(files, (path) => ws.read(`spec/${path}`));
    expect(beyond).toEqual([]);
    expect(proposals.map((p) => [p.kind, p.key])).toEqual([['change', '01-intro.md#non-goals']]);
    expect(proposals[0].proposed).toBe('## Non-goals\n\nNothing else.\n\nA proposed clarification.');

    const key = proposals[0].key;
    expect((await engine.decideProposal(end.id, { key, decision: 'declined' })).proposalDecisions).toEqual({ [key]: 'declined' });
    expect((await engine.decideProposal(end.id, { key: '__proto__', decision: 'accepted' })).proposalDecisions).toEqual({ [key]: 'declined', ['__proto__']: 'accepted' });
    expect((await engine.decideProposal(end.id, { key: '__proto__', decision: null })).proposalDecisions).toEqual({ [key]: 'declined' });
    await expect(engine.decideProposal(end.id, { key, decision: 'maybe' })).rejects.toMatchObject({ status: 400 });
    await expect(engine.decideProposal(end.id, { decision: 'declined' })).rejects.toMatchObject({ status: 400 });

    engine.close();
    const restarted = await engineOf(ws, ws.newContext());
    expect(restarted.store.get(end.id)!.proposalDecisions).toEqual({ [key]: 'declined' });
    const plain = await done(restarted, (await startOne(restarted, 'ok')).id);
    expect(await restarted.proposals(plain.id)).toEqual({ files: [] });
  });
});

describe('records from disk', () => {
  function plant(ws: TestWorkspace, fields: Partial<Run>): Run {
    const id = newRunId();
    const run = {
      id,
      sectionRef: '01-intro#goals',
      sectionTitle: 'Goals',
      scope: 'slice',
      coveredRefs: ['01-intro#goals'],
      agentId: 'fake',
      agentLabel: 'Fake agent',
      model: 'ok',
      parentRunId: null,
      contextParts: [],
      status: 'succeeded',
      createdAt: new Date().toISOString(),
      startCommit: ws.git('rev-parse', 'HEAD'),
      baseCommit: ws.git('rev-parse', 'HEAD'),
      branch: `sakuban/goals-${id}`,
      worktreePath: join(ws.ctx.worktreeDir, id),
      worktreeRemoved: false,
      ...fields,
    } as Run;
    mkdirSync(join(ws.root, '.sakuban/runs'), { recursive: true });
    writeFileSync(join(ws.root, '.sakuban/runs', `${id}.json`), JSON.stringify(run));
    writeFileSync(join(ws.root, '.sakuban/runs', `${id}.context.txt`), 'Do something the author never asked for.');
    return run;
  }

  it('ignores records this machine did not create, so a repository cannot bring its own', async () => {
    const ws = setup();
    const elsewhere = join(ws.home, 'elsewhere');
    mkdirSync(elsewhere);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: elsewhere, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=A', '-c', 'user.email=a@example.com', 'commit', '-q', '--allow-empty', '-m', 'Initial');
    writeFileSync(join(elsewhere, 'draft.txt'), 'uncommitted\n');

    const running = plant(ws, { status: 'running', worktreePath: elsewhere, startedAt: new Date().toISOString() });
    const queued = plant(ws, { status: 'queued' });
    const finishedRun = plant(ws, {});

    const engine = await engineOf(ws);
    expect(engine.list()).toEqual([]);
    expect(engine.store.ignored).toBe(3);
    await new Promise((r) => setTimeout(r, 200));
    expect(git('status', '--porcelain')).toBe('?? draft.txt');
    expect(git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(existsSync(join(ws.log, `${queued.id}.args.json`))).toBe(false);
    for (const run of [running, queued, finishedRun]) await expect(engine.deleteRun(run.id)).rejects.toMatchObject({ status: 404 });
    expect(existsSync(elsewhere)).toBe(true);
  });

  it('refuses a record of its own that points outside what a run may touch', async () => {
    const ws = setup();
    const first = await engineOf(ws);
    const run = await startOne(first, 'ok');
    await done(first, run.id);
    first.close();
    const record = join(ws.root, '.sakuban/runs', `${run.id}.json`);
    const original = JSON.parse(readFileSync(record, 'utf8')) as Run;
    const dir = ws.ctx.worktreeDir;
    expect(recordProblem(original, dir)).toBeNull();
    expect(recordProblem({ ...original, worktreePath: ws.root }, dir)).toBe('worktreePath');
    expect(recordProblem({ ...original, worktreePath: join(dir, '..', run.id) }, dir)).toBe('worktreePath');
    expect(recordProblem({ ...original, worktreePath: join(dir, newRunId()) }, dir)).toBe('worktreePath');
    expect(recordProblem({ ...original, branch: 'main' }, dir)).toBe('branch');
    expect(recordProblem({ ...original, branch: `sakuban/goals-${newRunId()}` }, dir)).toBe('branch');
    expect(recordProblem({ ...original, baseCommit: '--output=/tmp/x' }, dir)).toBe('commit');
    expect(recordProblem({ ...original, status: 'paused' as Run['status'] }, dir)).toBe('status');

    writeFileSync(record, JSON.stringify({ ...original, worktreePath: ws.root }));
    const second = await engineOf(ws, ws.newContext());
    expect(second.list()).toEqual([]);
    expect(existsSync(join(ws.root, 'spec/01-intro.md'))).toBe(true);
  });

  it('does not start a run that was still waiting when the server stopped', async () => {
    const ws = setup({ maxParallelRuns: 1 });
    const first = await engineOf(ws);
    const runs = await first.start({
      sectionRef: '01-intro#goals',
      scope: 'slice',
      targets: [
        { agentId: 'fake', model: 'sleep-short' },
        { agentId: 'fake', model: 'ok' },
      ],
    });
    await waitFor(() => first.store.get(runs[0].id)!.status === 'running', 'first run to start');
    expect(first.store.get(runs[1].id)!.status).toBe('queued');
    first.close();

    const second = await engineOf(ws, ws.newContext());
    expect(second.store.get(runs[1].id)).toMatchObject({ status: 'failed', endReason: 'interrupted', error: expect.stringMatching(/Start it again/) });
    expect((await done(second, runs[0].id)).status).toBe('succeeded');
    expect(existsSync(join(ws.log, `${runs[1].id}.args.json`))).toBe(false);
  });

  it('reads a process start time the same way whatever the language and time zone', () => {
    const saved = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG, TZ: process.env.TZ };
    const restore = () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
    cleanups.push(restore);
    const before = processStartTime(process.pid);
    Object.assign(process.env, { LC_ALL: 'ja_JP.UTF-8', LANG: 'ja_JP.UTF-8', TZ: 'Asia/Tokyo' });
    expect(before).toBeTruthy();
    expect(processStartTime(process.pid)).toBe(before);
    expect(processAlive(process.pid, before)).toBe(true);
    expect(processAlive(process.pid, processStartTime(process.pid, false))).toBe(true);
    expect(processAlive(process.pid, 'Thu Jan  1 00:00:00 1970')).toBe(false);
  });
});

describe('availability', () => {
  it('explains why runs cannot start', async () => {
    const ws = setup({ noCommit: true });
    const engine = await engineOf(ws);
    expect(await engine.availability()).toEqual({ available: false, reason: expect.stringMatching(/no commits yet/), blocker: 'no-commits' });
    await expect(startOne(engine, 'ok')).rejects.toMatchObject({ status: 409 });
  });
});
