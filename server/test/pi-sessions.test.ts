// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunEngine, type RunEngine } from '../runs/engine.ts';
import { FIXTURES, finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

/** Installs the fake `pi` on PATH. Returns a function that restores PATH. */
function installFakePi(): () => void {
  const bin = mkdtempSync(join(tmpdir(), 'sakuban-bin-'));
  const launcher = join(bin, 'pi');
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${join(FIXTURES, 'fake-pi.mjs')}" "$@"\n`);
  chmodSync(launcher, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous}`;
  return () => {
    process.env.PATH = previous;
    rmSync(bin, { recursive: true, force: true });
  };
}

async function setup(): Promise<{ ws: TestWorkspace; engine: RunEngine }> {
  const ws = makeWorkspace({ agents: { pi: { isolation: 'off' } } });
  cleanups.push(ws.cleanup);
  cleanups.push(installFakePi());
  const engine = await createRunEngine(ws.ctx, { pollMs: 40, killGraceMs: 800 });
  cleanups.push(() => engine.close());
  return { ws, engine };
}

const done = (engine: RunEngine, id: string) => waitFor(() => finished(engine.store.get(id)), `run ${id} to finish`);

describe('a Pi run’s session', () => {
  it('is recorded as saved only once Pi has written a message into it', async () => {
    const { ws, engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'pi', model: 'ok' }] });
    const end = await done(engine, run.id);
    expect(end.status).toBe('succeeded');
    expect(end.sessionId).toBe(run.sessionId);
    expect(end.sessionSaved).toBe(true);
    // Isolation off still tells Pi where the author's state folder holds its sessions.
    const args = JSON.parse(readFileSync(join(ws.log, `${run.id}.args.json`), 'utf8')) as string[];
    const dir = args.indexOf('--session-dir');
    expect(args.slice(dir, dir + 2)).toEqual(['--session-dir', join(ws.ctx.stateDir, 'pi-sessions')]);
  });

  it('offers no continuation for a run that ended before its first message', async () => {
    const { engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'pi', model: 'die' }] });
    const end = await done(engine, run.id);
    expect(end.status).toBe('failed');
    // An id was allocated for Pi, but Pi never wrote a session to open.
    expect(end.sessionId).toBe(run.sessionId);
    expect(end.sessionSaved).toBe(false);
    await expect(engine.cont(run.id)).rejects.toMatchObject({
      status: 409,
      message: 'The agent never saved a session for this run, so it cannot be continued.',
    });
    await expect(engine.resume(run.id)).rejects.toMatchObject({
      status: 409,
      message: 'The agent never saved a session for this run, so it cannot be resumed.',
    });
  });

  it('still resumes a failed run whose session was saved', async () => {
    const { engine } = await setup();
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'pi', model: 'fail' }] });
    const end = await done(engine, run.id);
    expect(end.status).toBe('failed');
    expect(end.sessionSaved).toBe(true);
    const child = await engine.resume(run.id);
    expect(child).toMatchObject({ parentRunId: run.id, continuation: 'resume' });
    await done(engine, child.id);
  });
});
