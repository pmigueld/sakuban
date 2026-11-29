import { describe, expect, it } from 'bun:test';
import { Run, RunEndReason, RunStatus, ScriptResult } from '../../core';
import { ENDING_LABEL, canResume, checkState, endingLabel, runDurationMs, scriptDurationMs, sectionRunStatus } from '../../lib/runs';

function makeRun(overrides: Partial<Run> & { id: string }): Run {
  return {
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: '2.1.0',
    model: 'fable',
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
    endReason: 'usage-limit',
    createdAt: '2026-11-14T01:00:00.000Z',
    startedAt: '2026-11-14T01:00:01.000Z',
    agentExitedAt: '2026-11-14T01:01:01.000Z',
    finishedAt: '2026-11-14T01:01:20.000Z',
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: `sakuban/${overrides.id}`,
    worktreePath: `/tmp/wt/${overrides.id}`,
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

function script(overrides: Partial<ScriptResult> = {}): ScriptResult {
  return {
    command: ['npm', 'test'],
    startedAt: '2026-11-14T01:05:00.000Z',
    finishedAt: '2026-11-14T01:05:30.000Z',
    exitCode: 0,
    signal: null,
    passed: true,
    error: null,
    outputTail: 'ok',
    ...overrides,
  };
}

describe('sectionRunStatus', () => {
  const cases: [RunStatus[], RunStatus | null][] = [
    [[], null], [['running'], 'running'], [['queued'], 'queued'], [['failed'], 'failed'],
    [['succeeded'], 'succeeded'], [['cancelled'], 'cancelled'],
    [['failed', 'running'], 'running'], [['queued', 'running'], 'running'],
    [['failed', 'queued'], 'queued'], [['failed', 'succeeded'], 'failed'],
    [['succeeded', 'failed'], 'succeeded'], [['cancelled', 'failed'], 'cancelled'],
  ];

  it.each(cases)('summarizes newest-first statuses %j as %s', (statuses, expected) => {
    const runs = statuses.map((status, index) => makeRun({ id: String(index), status }));
    expect(sectionRunStatus(runs)).toBe(expected);
  });
});

describe('runDurationMs', () => {
  it('ends at the moment the agent exited, not when Sakuban finished recording the run', () => {
    const run = makeRun({ id: 'r' });
    expect(runDurationMs(run)).toBe(60_000);
  });

  it('falls back to the finish time for a record with no agent exit time', () => {
    const run = makeRun({ id: 'r', agentExitedAt: undefined });
    expect(runDurationMs(run)).toBe(79_000);
  });

  it('keeps counting to now while the agent has not exited', () => {
    const run = makeRun({ id: 'r', status: 'running', agentExitedAt: null, finishedAt: null });
    expect(runDurationMs(run, Date.parse('2026-11-14T01:00:11.000Z'))).toBe(10_000);
  });

  it('is unknown for a run that never started', () => {
    expect(runDurationMs(makeRun({ id: 'r', startedAt: null }))).toBeNull();
  });
});

describe('scriptDurationMs', () => {
  it('measures a finished command from its start to its finish', () => {
    expect(scriptDurationMs(script())).toBe(30_000);
  });

  it('counts a running command up to now', () => {
    expect(scriptDurationMs(script({ finishedAt: null }), Date.parse('2026-11-14T01:05:12.000Z'))).toBe(12_000);
  });
});

describe('endingLabel', () => {
  it('names why a failed run failed', () => {
    expect(endingLabel(makeRun({ id: 'r' }))).toBe('Usage limit');
    expect(endingLabel(makeRun({ id: 'r', endReason: 'sign-in' }))).toBe('Signed out');
  });

  it('gives no ending for a run that did not fail', () => {
    expect(endingLabel(makeRun({ id: 'r', status: 'cancelled', endReason: 'cancelled' }))).toBeNull();
    expect(endingLabel(makeRun({ id: 'r', status: 'succeeded', endReason: 'completed' }))).toBeNull();
  });

  it('has a label for every ending', () => {
    const reasons: RunEndReason[] = [
      'completed',
      'agent-error',
      'usage-limit',
      'sign-in',
      'provider-error',
      'setup-failed',
      'cancelled',
      'timeout',
      'interrupted',
      'spawn-failed',
      'bring-out-failed',
    ];
    for (const reason of reasons) expect(ENDING_LABEL[reason]).toEqual(expect.any(String));
  });
});

describe('checkState', () => {
  it('is none without a check, running while it runs, then passed or failed', () => {
    expect(checkState(makeRun({ id: 'r' }))).toBe('none');
    expect(checkState(makeRun({ id: 'r', check: null }))).toBe('none');
    expect(checkState(makeRun({ id: 'r', check: script({ finishedAt: null }) }))).toBe('running');
    expect(checkState(makeRun({ id: 'r', check: script({ passed: true }) }))).toBe('passed');
    expect(checkState(makeRun({ id: 'r', check: script({ passed: false, exitCode: 1 }) }))).toBe('failed');
  });
});

describe('canResume', () => {
  const alone = (run: Run) => [run];

  it('offers a run that stopped on a usage limit, with its worktree and session', () => {
    const run = makeRun({ id: 'r' });
    expect(canResume(run, alone(run), 'current')).toBe(true);
  });

  it('offers a cancelled run too', () => {
    const run = makeRun({ id: 'r', status: 'cancelled', endReason: 'cancelled' });
    expect(canResume(run, alone(run), 'current')).toBe(true);
  });

  it('refuses a run that succeeded, or is still going', () => {
    const done = makeRun({ id: 'r', status: 'succeeded', endReason: 'completed' });
    const going = makeRun({ id: 'r', status: 'running', endReason: null });
    expect(canResume(done, alone(done), 'current')).toBe(false);
    expect(canResume(going, alone(going), 'current')).toBe(false);
  });

  it('refuses a run that never got to start its agent', () => {
    for (const endReason of ['setup-failed', 'spawn-failed'] as const) {
      const run = makeRun({ id: 'r', endReason });
      expect(canResume(run, alone(run), 'current')).toBe(false);
    }
    const noStart = makeRun({ id: 'r', startedAt: null });
    expect(canResume(noStart, alone(noStart), 'current')).toBe(false);
  });

  it('needs a session to pick up', () => {
    const run = makeRun({ id: 'r', sessionId: null });
    expect(canResume(run, alone(run), 'current')).toBe(false);
  });

  it('needs that session to have been saved, not merely allocated', () => {
    const unsaved = makeRun({ id: 'r', sessionSaved: false });
    expect(canResume(unsaved, alone(unsaved), 'current')).toBe(false);
    const older = makeRun({ id: 'r' });
    expect(canResume(older, alone(older), 'current')).toBe(true);
  });

  it('needs its worktree, and refuses one that was removed', () => {
    const removed = makeRun({ id: 'r', worktreeRemoved: true });
    const gone = makeRun({ id: 'r', worktreePath: null });
    expect(canResume(removed, alone(removed), 'current')).toBe(false);
    expect(canResume(gone, alone(gone), 'current')).toBe(false);
  });

  it('refuses a run that already has a continuation or a resumed run', () => {
    const run = makeRun({ id: 'parent' });
    const child = makeRun({ id: 'child', parentRunId: 'parent', continuation: 'resume', status: 'running', endReason: null });
    expect(canResume(run, [run, child], 'current')).toBe(false);
  });

  it('needs the specification as it was, so a changed one is continued instead', () => {
    const run = makeRun({ id: 'r' });
    expect(canResume(run, alone(run), 'stale')).toBe(false);
    expect(canResume(run, alone(run), 'orphaned')).toBe(false);
  });

  it('waits while the check runs', () => {
    const run = makeRun({ id: 'r', check: script({ finishedAt: null }) });
    expect(canResume(run, alone(run), 'current')).toBe(false);
  });
});
