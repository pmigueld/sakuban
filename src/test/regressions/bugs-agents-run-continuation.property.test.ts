import fc from 'fast-check';
import { describe, expect, it } from 'bun:test';
import type { Run } from '../../core';
import { canResume, type Staleness } from '../../lib/runs';

function runWith(overrides: Partial<Run>): Run {
  return {
    id: '20260101-000000001-abcdef',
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
    sessionId: 'session-1',
    parentRunId: null,
    revision: 'rev-a',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'failed',
    endReason: 'agent-error',
    createdAt: '2026-11-14T01:00:00.000Z',
    startedAt: '2026-11-14T01:00:01.000Z',
    agentExitedAt: '2026-11-14T01:01:01.000Z',
    finishedAt: '2026-11-14T01:01:20.000Z',
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: 'sakuban/20260101-000000001-abcdef',
    worktreePath: '/tmp/wt/20260101-000000001-abcdef',
    worktreeRemoved: false,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      costUsd: null,
      costIsEstimate: false,
      turns: 1,
      reasoningTokens: null,
      complete: true,
      byModel: {},
    },
    outcome: null,
    verdict: null,
    error: null,
    ...overrides,
  } as Run;
}

const savedChoices = fc.constantFrom(true, false, undefined);

describe('never offer a Pi continuation whose session was not saved (1167cc0)', () => {
  it('never offers a resume for a run whose session was not saved, whatever else would allow one', () => {
    fc.assert(
      fc.property(savedChoices, fc.constantFrom<Staleness>('current', 'stale', 'orphaned'), fc.boolean(), (sessionSaved, stale, removed) => {
        const run = runWith({ sessionSaved, worktreeRemoved: removed });
        if (canResume(run, [run], stale)) expect(run.sessionSaved).not.toBe(false);
      }),
      { numRuns: 30 }
    );
  });

  it('offers a resume exactly when the session was saved or predates the answer, all else equal', () => {
    fc.assert(
      fc.property(savedChoices, (sessionSaved) => {
        const run = runWith({ sessionSaved });
        expect(canResume(run, [run], 'current')).toBe(sessionSaved !== false);
      }),
      { numRuns: 30 }
    );
  });
});
