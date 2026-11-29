// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../../src/core/types.ts';
import { createRunEngine, type RunEngine } from '../../runs/engine.ts';
import { FIXTURES, finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

let ws: TestWorkspace;
let engine: RunEngine;
let sequence = 0;
let restorePi: () => void;

function installFakePi(): () => void {
  const bin = mkdtempSync(join(tmpdir(), 'sakuban-pi-bin-'));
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

beforeAll(async () => {
  ws = makeWorkspace({ agents: { pi: { isolation: 'off' } } });
  restorePi = installFakePi();
  engine = await createRunEngine(ws.ctx, { pollMs: 40, killGraceMs: 300 });
});

afterAll(async () => {
  await engine.close();
  restorePi();
  ws.cleanup();
});

function runRecord(id: string, worktreePath: string, sessionId: string, sessionSaved: boolean | undefined): Run {
  const at = '2026-11-14T01:00:00.000Z';
  return {
    id,
    sectionRef: '01-intro#goals',
    sectionTitle: 'Goals',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'pi',
    agentLabel: 'Pi',
    agentVersion: '1.5.2',
    model: 'fake/fake-model',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId,
    sessionSaved,
    parentRunId: null,
    revision: 'rev-a',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'failed',
    endReason: 'agent-error',
    createdAt: at,
    startedAt: at,
    agentExitedAt: at,
    finishedAt: at,
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: `sakuban/x-${id}`,
    worktreePath,
    worktreeRemoved: false,
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, costIsEstimate: false, turns: 1, reasoningTokens: null, complete: true, byModel: {} },
    outcome: null,
    verdict: null,
    error: 'the agent failed',
    exitCode: null,
  } as Run;
}

const sessionId = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,19}$/),
  fc.stringMatching(/^[^A-Za-z0-9_].{0,10}$/)
);

describe('never offer a Pi continuation whose session was not saved (1167cc0)', () => {
  it('refuses a continuation and a resume before reading the session id when nothing was saved, and reads the id once something was', async () => {
    await fc.assert(
      fc.asyncProperty(sessionId, async (given) => {
        for (const validId of [false, true]) {
          for (const saved of [false, true, undefined]) {
            if (saved !== false && validId) continue;
            const id = `20260101-${String(sequence++).padStart(9, '0')}-abcdef`;
            const worktreePath = join(ws.ctx.worktreeDir, id);
            mkdirSync(worktreePath, { recursive: true });
            const session = validId ? given || 'session-1' : `!${given}`;
            engine.store.save(runRecord(id, worktreePath, session, saved));
            if (saved === false) {
              await expect(engine.cont(id)).rejects.toMatchObject({
                status: 409,
                message: 'The agent never saved a session for this run, so it cannot be continued.',
              });
              await expect(engine.resume(id)).rejects.toMatchObject({
                status: 409,
                message: 'The agent never saved a session for this run, so it cannot be resumed.',
              });
            } else {
              await expect(engine.cont(id)).rejects.toMatchObject({ status: 409, message: 'The session this run reported cannot be resumed.' });
              await expect(engine.resume(id)).rejects.toMatchObject({ status: 409, message: 'The session this run reported cannot be resumed.' });
            }
          }
        }
      }),
      { numRuns: 8 }
    );
  }, 60_000);

  it('keeps for the run what Pi itself wrote: a saved session file or none', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const behavior of ['ok', 'fail', 'die']) {
          const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'pi', model: behavior }] });
          const end = await waitFor(() => finished(engine.store.get(run.id)), `run ${run.id} to finish`);
          const written = end.sessionId !== null && existsSync(join(ws.log, 'sessions', end.sessionId));
          expect(end.sessionSaved).toBe(written);
          const args = JSON.parse(readFileSync(join(ws.log, `${run.id}.args.json`), 'utf8')) as string[];
          expect(args[args.indexOf('--session-dir') + 1]).toBe(join(ws.ctx.stateDir, 'pi-sessions'));
        }
      }),
      { numRuns: 1 }
    );
  }, 60_000);
});
