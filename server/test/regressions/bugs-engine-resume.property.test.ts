// @vitest-environment node
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, RunEndReason } from '../../../src/core/types.ts';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { INTRO, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 10, killGraceMs: 400 };

const CLAUSES: Partial<Record<RunEndReason, string>> = {
  'usage-limit': 'reached its usage limit',
  'sign-in': 'sign-in failed',
  'provider-error': 'model provider failed',
  timeout: 'ran past its time limit',
  cancelled: 'the author stopped it',
  interrupted: 'machine or Sakuban stopped while you were working',
  'bring-out-failed': 'could not bring your work out',
  'agent-error': 'ended with an error',
};

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

describe('resume a run that stopped early (e1bfca9)', () => {
  it('says in the resumed or continued run’s note how the last turn ended, whatever that ending was', async () => {
    cleanups.push(installFakeClaude());
    const ws: TestWorkspace = makeWorkspace();
    cleanups.push(ws.cleanup);
    const engine = await createRunEngine(ws.ctx, OPTIONS);
    cleanups.push(() => engine.close());
    let round = 0;
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z ]{3,80}$/), async (saidSome) => {
        for (const endReason of Object.keys(CLAUSES) as RunEndReason[]) {
          for (const resume of [false, true]) {
            round++;
            const [parent] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
            await done(engine, parent.id);
            const error = saidSome ? `the agent said: ${saidSome}` : null;
            const ending: Run = {
              ...engine.store.get(parent.id)!,
              status: endReason === 'cancelled' ? 'cancelled' : 'failed',
              endReason,
              error,
              resetsAt: endReason === 'usage-limit' ? new Date(1790000000 * 1000).toISOString() : null,
              finishedAt: new Date().toISOString(),
            };
            engine.store.save(ending);
            if (resume) {
              const child = await engine.resume(parent.id);
              expect(child.continuation).toBe('resume');
              const note = engine.context(child.id).context;
              expect(note.startsWith('<sakuban_resume')).toBe(true);
              expect(note).toContain('did not finish:');
              expect(note).toContain(CLAUSES[endReason]!);
              await done(engine, child.id);
            } else {
              ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', `Build a feature, round ${round}.`));
              const child = await engine.cont(parent.id);
              expect(child.continuation).toBe('changes');
              const note = engine.context(child.id).context;
              expect(note.startsWith('<sakuban_continue')).toBe(true);
              expect(note).toContain('Your last turn did not finish:');
              expect(note).toContain(CLAUSES[endReason]!);
              await done(engine, child.id);
            }
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 240_000);

  it('refuses to resume a run that finished, and one whose worktree is gone', async () => {
    cleanups.push(installFakeClaude());
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const engine = await createRunEngine(ws.ctx, OPTIONS);
    cleanups.push(() => engine.close());
    const [ok] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
    await done(engine, ok.id);
    await expect(engine.resume(ok.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/finished/) });
    const [limited] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'limit' }] });
    const stranded = await done(engine, limited.id);
    expect(stranded).toMatchObject({ status: 'failed', endReason: 'usage-limit' });
    await engine.removeWorktree(limited.id);
    await expect(engine.resume(limited.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worktree has been removed/) });
  }, 30_000);

  it('refuses a session id or model from a record that cannot go on a command line', async () => {
    cleanups.push(installFakeClaude());
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const engine: RunEngine = await createRunEngine(ws.ctx, OPTIONS);
    cleanups.push(() => engine.close());
    const badSessions = ['-rf', 'has space', 'has/slash', 'has;semi', 'has\nnewline', '.leading-dot', 'x'.repeat(201)];
    const badModels = ['-model', ' leading', 'trailing ', 'has\nnewline', 'x'.repeat(201)];
    const cases: Array<{ field: 'session' | 'model'; value: string; resume: boolean }> = [
      ...badSessions.map((value) => ({ field: 'session' as const, value, resume: true })),
      ...badModels.map((value) => ({ field: 'model' as const, value, resume: true })),
      ...badSessions.map((value) => ({ field: 'session' as const, value, resume: false })),
      ...badModels.map((value) => ({ field: 'model' as const, value, resume: false })),
    ];
    let round = 0;
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        const [parent] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
        await done(engine, parent.id);
        const record = engine.store.get(parent.id)!;
        for (const { field, value, resume } of cases) {
          round++;
          engine.store.save({
            ...record,
            ...(resume ? { status: 'failed' as const, endReason: 'interrupted' as const } : {}),
            [field === 'session' ? 'sessionId' : 'model']: value,
          });
          if (!resume) ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', `Build a feature, validation ${round}.`));
          const attempt = resume ? engine.resume(parent.id) : engine.cont(parent.id);
          if (field === 'session') await expect(attempt).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot be resumed/) });
          else await expect(attempt).rejects.toMatchObject({ status: 400 });
        }
        expect(engine.store.all().filter((run) => run.parentRunId === parent.id)).toEqual([]);
      }),
      { numRuns: 1 }
    );
  }, 60_000);
});
