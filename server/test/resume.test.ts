// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunEngine, type RunEngine } from '../runs/engine.ts';
import { INTRO, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

async function setup(): Promise<{ ws: TestWorkspace; engine: RunEngine }> {
  const ws = makeWorkspace();
  cleanups.push(ws.cleanup);
  cleanups.push(installFakeClaude());
  const engine = await createRunEngine(ws.ctx, { pollMs: 40, killGraceMs: 800 });
  cleanups.push(() => engine.close());
  return { ws, engine };
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

/** A Claude Code run that the fake `claude` stops on its usage limit. */
async function limited(engine: RunEngine) {
  const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'limit' }] });
  return done(engine, run.id);
}

describe('a run stopped by a usage limit', () => {
  it('says so, with when the limit resets, from what the agent reported', async () => {
    const { engine } = await setup();
    const end = await limited(engine);
    expect(end).toMatchObject({ status: 'failed', endReason: 'usage-limit', resetsAt: new Date(1790000000 * 1000).toISOString() });
    expect(end.error).toMatch(/usage limit/i);
    // The agent's half-done work is kept on its branch, as for any ending.
    expect(end.outcome!.files.map((f) => f.path)).toEqual(['work.txt']);
  });

  it('is resumed in the same worktree and session with a fixed note, and carries on', async () => {
    const { ws, engine } = await setup();
    const first = await limited(engine);

    const next = await engine.resume(first.id);
    expect(next).toMatchObject({
      parentRunId: first.id,
      continuation: 'resume',
      branch: first.branch,
      worktreePath: first.worktreePath,
      sessionId: first.sessionId,
      baseCommit: first.baseCommit,
      revision: first.revision,
      status: 'queued',
      resetsAt: null,
      outcome: null,
    });
    const end = await done(engine, next.id);
    expect(end.status).toBe('succeeded');

    const args = JSON.parse(readFileSync(join(ws.log, `${next.id}.args.json`), 'utf8'));
    expect(args[args.indexOf('--resume') + 1]).toBe(first.sessionId);
    const note = readFileSync(join(ws.log, `${next.id}.stdin.txt`), 'utf8');
    expect(note).toMatch(/^<sakuban_resume run="[^"]+" target="01-intro#goals"/);
    expect(note).toContain('usage limit');
    expect(note).toContain('the specification has not changed');
    expect(engine.context(next.id).context).toBe(note);
    // The parent's half-done work and the resumed turn are both on the branch.
    expect(readFileSync(join(first.worktreePath!, 'work.txt'), 'utf8')).toBe(`started ${first.id}\ncontinued ${next.id}\n`);
  });

  it('is not resumed twice, even when asked twice at once', async () => {
    const { engine } = await setup();
    const first = await limited(engine);
    const results = await Promise.allSettled([engine.resume(first.id), engine.resume(first.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const children = engine.store.all().filter((r) => r.parentRunId === first.id);
    expect(children).toHaveLength(1);
    await done(engine, children[0].id);
    await expect(engine.resume(first.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already continued/) });
  });

  it('is continued instead once the specification has changed, and the note says the last turn did not finish', async () => {
    const { ws, engine } = await setup();
    const first = await limited(engine);
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature that also logs.'));
    await expect(engine.resume(first.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Continue it instead/) });

    const next = await engine.cont(first.id);
    expect(next.continuation).toBe('changes');
    await done(engine, next.id);
    const note = readFileSync(join(ws.log, `${next.id}.stdin.txt`), 'utf8');
    expect(note).toContain('Your last turn did not finish: the account behind you reached its usage limit.');
  });
});

describe('resuming', () => {
  it('refuses a run that finished, and one whose worktree is gone', async () => {
    const { engine } = await setup();
    const [ok] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
    await done(engine, ok.id);
    await expect(engine.resume(ok.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/finished/) });

    const first = await limited(engine);
    await engine.removeWorktree(first.id);
    await expect(engine.resume(first.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worktree has been removed/) });
  });

  it('refuses a run whose agent cannot resume a session', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const engine = await createRunEngine(ws.ctx, { pollMs: 40, killGraceMs: 800 });
    cleanups.push(() => engine.close());
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'fail' }] });
    await done(engine, run.id);
    await expect(engine.resume(run.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe('the note for a run that did not finish', () => {
  it('tells an agent whose work was not brought out that it is still where it left it', async () => {
    const { unfinishedReason } = await import('../runs/continuation.ts');
    expect(unfinishedReason({ status: 'failed', endReason: 'bring-out-failed', error: 'docker said no' })).toBe(
      'Sakuban could not bring your work out of your container or sandbox, where it still is, as you left it'
    );
  });
});
