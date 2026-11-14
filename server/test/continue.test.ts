// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildWorkspace, compileContext, contextDrift } from '../../src/core/index.ts';
import { buildContinuationNote, contextBlocks } from '../runs/continuation.ts';
import { createRunEngine, type RunEngine } from '../runs/engine.ts';
import { INTRO, OTHER, finished, installFakeClaude, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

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

describe('Claude Code runs', () => {
  it('starts Claude Code with the default flags and a session it chose', async () => {
    const { ws, engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku', effort: 'low' }] });
    expect(run.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    const end = await done(engine, run.id);
    expect(end.status).toBe('succeeded');
    const args = JSON.parse(readFileSync(join(ws.log, `${run.id}.args.json`), 'utf8'));
    expect(args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'auto',
      '--permission-prompts',
      'none',
      '--disallowedTools',
      'Bash(git push *)',
      '--session-id',
      run.sessionId,
      '--model',
      'haiku',
      '--effort',
      'low',
    ]);
    expect(end.command.slice(1)).toEqual(args);
    expect(end.agentVersion).toBe('9.9.9');
    expect(end.resolvedModel).toBe('claude-haiku-test');
    await expect(
      engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku', effort: 'huge' }] })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: '--dangerously-skip-permissions' }] })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('continuing a run', () => {
  it('makes one continuation when asked twice at once, and reads it back after a restart', async () => {
    const { ws, engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
    await done(engine, run.id);
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature that also logs.'));

    const results = await Promise.allSettled([engine.cont(run.id), engine.cont(run.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    const continuations = engine.store.all().filter((r) => r.parentRunId === run.id);
    expect(continuations).toHaveLength(1);
    expect((await done(engine, continuations[0].id)).status).toBe('succeeded');

    engine.close();
    const restarted = await createRunEngine(ws.newContext(), { pollMs: 40, killGraceMs: 800 });
    cleanups.push(() => restarted.close());
    expect(restarted.list().map((r) => r.id).sort()).toEqual([run.id, continuations[0].id].sort());
  });

  it('refuses when nothing changed and continues with the spec delta when it did', async () => {
    const { ws, engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
    const first = await done(engine, run.id);
    expect(first.status).toBe('succeeded');

    await expect(engine.cont(run.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Nothing in the specification/) });

    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature that also logs.'));
    const next = await engine.cont(run.id);
    expect(next).toMatchObject({
      parentRunId: run.id,
      branch: first.branch,
      worktreePath: first.worktreePath,
      sessionId: first.sessionId,
      baseCommit: first.baseCommit,
      status: 'queued',
    });
    expect(next.revision).not.toBe(first.revision);
    const end = await done(engine, next.id);
    expect(end.status).toBe('succeeded');

    const args = JSON.parse(readFileSync(join(ws.log, `${next.id}.args.json`), 'utf8'));
    expect(args).toContain('--resume');
    expect(args[args.indexOf('--resume') + 1]).toBe(first.sessionId);
    expect(args).not.toContain('--session-id');
    expect(args).toContain('--permission-mode');

    const note = readFileSync(join(ws.log, `${next.id}.stdin.txt`), 'utf8');
    expect(note).toBe(engine.context(next.id).context);
    expect(note).toContain('## What changed');
    expect(note).toContain('-Build a feature. See [[02-other#detail]].');
    expect(note).toContain('+Build a feature that also logs. See [[02-other#detail]].');
    expect(note).not.toContain('<brief>');

    // Measured from the original base, so the diff holds both turns; usage is this turn's own.
    expect(end.outcome!.files.map((f) => f.path)).toEqual(['work.txt']);
    expect(end.outcome!.added).toBe(2);
    expect(end.usage).toMatchObject({ inputTokens: 10, outputTokens: 20, complete: true });
    expect(end.outcome!.summary).toBe('Updated for the new specification.');

    await expect(engine.cont(run.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already continued/) });
  });

  it('refuses agents that cannot resume and runs without a worktree', async () => {
    const { ws, engine } = await setup();
    const [custom] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
    await done(engine, custom.id);
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Changed.'));
    await expect(engine.cont(custom.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot resume/) });

    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'claude', model: 'haiku' }] });
    await done(engine, run.id);
    ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Changed again.'));
    await engine.removeWorktree(run.id);
    await expect(engine.cont(run.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worktree has been removed/) });
  });
});

describe('continuation note', () => {
  it('diffs each changed part, including a reference', () => {
    const files = (intro: string, other: string) => [
      { path: '01-intro.md', content: intro, hash: 'a', mtimeMs: 0 },
      { path: '02-other.md', content: other, hash: 'b', mtimeMs: 0 },
    ];
    const before = compileContext(buildWorkspace(files(INTRO, OTHER)), '01-intro#goals', 'slice')!;
    const after = compileContext(buildWorkspace(files(INTRO, OTHER.replace('Details.', 'More details.'))), '01-intro#goals', 'slice')!;
    expect(contextBlocks(before.text).map((b) => `${b.role}:${b.ref}`)).toEqual([
      'lineage:01-intro#intro',
      'reference:02-other#detail',
      'target:01-intro#goals',
    ]);
    const drift = contextDrift(before.parts, after.parts)!;
    expect(drift).toEqual({ target: false, context: ['02-other#detail'] });
    const note = buildContinuationNote({ parentRunId: 'r1', before: before.text, now: after, drift });
    expect(note).toContain('### Reference: Detail (02-other#detail), changed');
    expect(note).toContain('-Details.');
    expect(note).toContain('+More details.');
    expect(note).not.toContain('Target:');
  });
});
