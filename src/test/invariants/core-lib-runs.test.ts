import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  Run,
  RunEndReason,
  RunStatus,
  SpecWorkspace,
  TokenCounts,
  buildWorkspace,
  compileContext,
  parseChapter,
  emptyTokenCounts,
} from '../../core';
import {
  canResume,
  checkState,
  currentRevision,
  endingLabel,
  groupRunsByRef,
  isActive,
  runDurationMs,
  runLabel,
  scriptDurationMs,
  sectionRunStatus,
  staleness,
  sumTokens,
} from '../../lib/runs';
import { formatCost, formatDateTime, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { ISOLATION_EXPLAINED, ISOLATION_WORD, runIsolationMode, runIsolationName } from '../../lib/isolation';
import { LEGACY_HANDLED_KEY, LEGACY_KEY, LegacyDocument, legacyToMarkdown, parseLegacy, pendingLegacy } from '../../lib/legacy';
import { specFromPlans, specPlansArbitrary } from './coreArbitraries';

const RUN_RUNS = 120;

function runOf(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    sectionRef: 'a#s',
    sectionTitle: 'S',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'agent',
    agentLabel: 'Agent',
    agentVersion: null,
    model: null,
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'revision',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: { ...emptyTokenCounts(), turns: null, byModel: {}, complete: false, costIsEstimate: false },
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
    ...overrides,
  };
}

function tokenCountsOf(values: Partial<TokenCounts>): TokenCounts {
  return { ...emptyTokenCounts(), ...values };
}

const STATUSES: RunStatus[] = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];


const TIMEOUT = 30_000;

describe('run helper invariants', () => {
  it('a section’s run status is running if any is running, else queued if any is queued, else the first run’s status', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...STATUSES), { maxLength: 5 }), (statuses) => {
        const runs = statuses.map((status, index) => runOf({ id: `run-${index}`, status }));
        const expected = statuses.includes('running') ? 'running' : statuses.includes('queued') ? 'queued' : (statuses[0] ?? null);
        expect(sectionRunStatus(runs)).toBe(expected);
        if (statuses.length > 0) expect(sectionRunStatus(runs)).not.toBeNull();
      }),
      { numRuns: RUN_RUNS }
    );
  });

  it('grouping runs puts every run in exactly one group, newest first inside a group', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom('a#s', 'a#t', 'b#s'), fc.integer({ min: 0, max: 1000 })), { maxLength: 8 }), (entries) => {
        const runs = entries.map(([ref, day], index) => runOf({ id: `run-${index}`, sectionRef: ref, createdAt: `2026-01-${String((day % 28) + 1).padStart(2, '0')}T00:00:00.000Z` }));
        const groups = groupRunsByRef(runs);
        const grouped = [...groups.values()].flat();
        expect(grouped.length).toBe(runs.length);
        expect(new Set(grouped).size).toBe(runs.length);
        for (const [ref, list] of groups) {
          expect(list.every((run) => run.sectionRef === ref)).toBe(true);
          for (let index = 1; index < list.length; index += 1) expect(list[index - 1].createdAt >= list[index].createdAt).toBe(true);
        }
        for (const run of runs) expect(groups.get(run.sectionRef)).toContain(run);
      }),
      { numRuns: RUN_RUNS }
    );
  });

  it('usage totals add every reported number and stay null where nothing reported one', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.record({ input: fc.option(fc.nat({ max: 1000 }), { nil: null }), output: fc.option(fc.nat({ max: 1000 }), { nil: null }), cost: fc.option(fc.double({ min: 0, max: 10, noNaN: true }), { nil: null }) })), (entries) => {
        const runs = entries.map((entry, index) =>
          runOf({ id: `run-${index}`, usage: { ...emptyTokenCounts(), turns: null, byModel: {}, complete: false, costIsEstimate: false, inputTokens: entry.input, outputTokens: entry.output, costUsd: entry.cost } })
        );
        const total = sumTokens(runs);
        const sumOrNull = (values: Array<number | null>) => (values.every((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0));
        expect(total.inputTokens).toBe(sumOrNull(entries.map((entry) => entry.input)));
        expect(total.outputTokens).toBe(sumOrNull(entries.map((entry) => entry.output)));
        const costs = entries.map((entry) => entry.cost);
        if (costs.every((cost) => cost === null)) expect(total.costUsd).toBeNull();
        else expect(total.costUsd).toBeCloseTo(costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0), 9);
        expect(total.cacheReadTokens).toBeNull();
        expect(total.reasoningTokens).toBeNull();
      }),
      { numRuns: RUN_RUNS }
    );
  });

  it('check state is none, running, passed or failed from whether the check finished and passed', { timeout: TIMEOUT }, () => {
    expect(checkState(runOf())).toBe('none');
    expect(checkState(runOf({ check: { command: [], startedAt: 'x', finishedAt: null, exitCode: null, signal: null, passed: false, error: null, outputTail: '' } }))).toBe('running');
    expect(checkState(runOf({ check: { command: [], startedAt: 'x', finishedAt: 'y', exitCode: 0, signal: null, passed: true, error: null, outputTail: '' } }))).toBe('passed');
    expect(checkState(runOf({ check: { command: [], startedAt: 'x', finishedAt: 'y', exitCode: 1, signal: null, passed: false, error: null, outputTail: '' } }))).toBe('failed');
  });

  it('a run is active while queued or running, and its duration is measured from the start to the first ending it has, never negative', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.constantFrom(...STATUSES), fc.option(fc.integer({ min: 0, max: 100000 }), { nil: null }), fc.option(fc.integer({ min: 0, max: 100000 }), { nil: null }), (status, exited, finished) => {
        const run = runOf({ status, agentExitedAt: exited === null ? null : '2026-01-01T00:00:02.000Z', finishedAt: finished === null ? null : '2026-01-01T00:00:03.000Z' });
        expect(isActive(run)).toBe(status === 'queued' || status === 'running');
        expect(runDurationMs(run, Date.parse('2026-01-01T00:00:10.000Z'))).toBeNull();
        const started = runOf({ ...run, startedAt: '2026-01-01T00:00:00.000Z' });
        const duration = runDurationMs(started, Date.parse('2026-01-01T00:00:10.000Z'));
        expect(duration).not.toBeNull();
        expect(duration!).toBeGreaterThanOrEqual(0);
        if (exited !== null) expect(duration).toBe(2000);
        else if (finished !== null) expect(duration).toBe(3000);
        else expect(duration).toBe(10000);
        const invalid = runOf({ startedAt: 'not a date' });
        expect(runDurationMs(invalid, Date.now())).toBeNull();
      }),
      { numRuns: RUN_RUNS }
    );
    const script = { command: [], startedAt: '2026-01-01T00:00:00.000Z', finishedAt: null, exitCode: null, signal: null, passed: false, error: null, outputTail: '' };
    expect(scriptDurationMs(script, Date.parse('2026-01-01T00:00:04.000Z'))).toBe(4000);
    expect(scriptDurationMs(script, Date.parse('2026-01-01T00:00:04.000Z'))).toBeGreaterThanOrEqual(0);
    expect(scriptDurationMs({ ...script, startedAt: 'nope' })).toBeNull();
  });

  it('an ending label is shown only for a failed run that has an ending, and a run label joins what is known', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.constantFrom(...STATUSES), fc.option(fc.constantFrom<RunEndReason>('completed', 'agent-error', 'usage-limit', 'cancelled', 'timeout'), { nil: null }), (status, endReason) => {
        const run = runOf({ status, endReason });
        expect(endingLabel(run) === null).toBe(!(status === 'failed' && endReason !== null));
        expect(runLabel(run)).toBe(['Agent', run.model, run.effort].filter(Boolean).join(' · '));
        expect(runLabel(run)).not.toMatch(/ · · /);
      }),
      { numRuns: RUN_RUNS }
    );
  });

  it('a run is stale against the context’s current revision, orphaned only when its section is gone', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), fc.constantFrom<'slice' | 'chain'>('slice', 'chain'), fc.constantFrom('same', 'other'), (plans, seed, scope, revisionKind) => {
        const workspace: SpecWorkspace = buildWorkspace(specFromPlans(plans));
        const section = workspace.sections[seed % workspace.sections.length];
        const revision = currentRevision(workspace, section.ref, scope);
        expect(revision).toBe(compileContext(workspace, section.ref, scope)!.revision);
        expect(currentRevision(workspace, section.ref, scope)).toBe(revision);
        const run = runOf({ sectionRef: section.ref, scope, revision: revisionKind === 'same' ? revision! : 'an older revision' });
        expect(staleness(workspace, run)).toBe(revisionKind === 'same' ? 'current' : 'stale');
        expect(staleness(workspace, runOf({ sectionRef: 'gone#gone', revision: 'x' }))).toBe('orphaned');
        expect(currentRevision(workspace, 'gone#gone', 'slice')).toBeNull();
      }),
      { numRuns: RUN_RUNS }
    );
  });

  it('canResume holds exactly when the run can be reopened: a stopped run with a saved session, a worktree, no continuation and a current context', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STATUSES),
        fc.option(fc.constantFrom<RunEndReason>('setup-failed', 'spawn-failed', 'cancelled', 'timeout'), { nil: null }),
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.boolean(), { nil: undefined }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom('none', 'running', 'passed', 'failed'),
        fc.constantFrom<'current' | 'stale' | 'orphaned'>('current', 'stale', 'orphaned'),
        (status, endReason, hasStart, hasSession, sessionSaved, hasWorktree, removed, hasChild, check, stale) => {
          const checkResult =
            check === 'none'
              ? null
              : check === 'running'
                ? { command: [], startedAt: 'x', finishedAt: null, exitCode: null, signal: null, passed: false, error: null, outputTail: '' }
                : { command: [], startedAt: 'x', finishedAt: 'y', exitCode: check === 'passed' ? 0 : 1, signal: null, passed: check === 'passed', error: null, outputTail: '' };
          const run = runOf({
            status,
            endReason,
            startedAt: hasStart ? '2026-01-01T00:00:00.000Z' : null,
            sessionId: hasSession ? 'session' : null,
            sessionSaved,
            worktreePath: hasWorktree ? '/worktree' : null,
            worktreeRemoved: removed,
            check: checkResult,
          });
          const runs = hasChild ? [runOf({ id: 'child', parentRunId: run.id })] : [];
          const expected =
            (status === 'failed' || status === 'cancelled') &&
            endReason !== 'setup-failed' &&
            endReason !== 'spawn-failed' &&
            hasStart &&
            hasSession &&
            sessionSaved !== false &&
            hasWorktree &&
            !removed &&
            !hasChild &&
            stale === 'current' &&
            check !== 'running';
          expect(canResume(run, runs, stale)).toBe(expected);
        }
      ),
      { numRuns: RUN_RUNS }
    );
  });
});

describe('format invariants', () => {
  it('token counts are shown in full below a thousand, in thousands below a million, and in millions above', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), (value) => {
        const text = formatTokens(value);
        if (value < 1000) expect(text).toBe(String(Math.round(value)));
        else if (value < 1_000_000) expect(text.endsWith('k')).toBe(true);
        else expect(text.endsWith('M')).toBe(true);
        expect(text).not.toContain('NaN');
      }),
      { numRuns: RUN_RUNS }
    );
    expect(formatTokens(null)).toBe('—');
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1000)).toBe('1k');
    expect(formatTokens(1_500_000)).toBe('1.5M');
  });

  it('a duration is a whole number of seconds, minutes or hours and is never negative, and a cost always starts with a dollar sign', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400_000_000 }), (ms) => {
        expect(formatDuration(ms)).toMatch(/^(\d+h \d+m|\d+m \d{2}s|\d+s)$/);
        expect(formatDuration(ms)).not.toBe('—');
      }),
      { numRuns: RUN_RUNS }
    );
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1000, noNaN: true }), (usd) => {
        expect(formatCost(usd) === '<$0.01' || formatCost(usd).startsWith('$')).toBe(true);
        if (usd === 0) expect(formatCost(usd)).toBe('$0');
        if (usd > 0 && usd < 0.01) expect(formatCost(usd)).toBe('<$0.01');
        if (usd >= 0.01 && usd < 10) expect(formatCost(usd)).toMatch(/^\$\d+\.\d{2}$/);
      }),
      { numRuns: RUN_RUNS }
    );
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
    expect(formatCost(null)).toBe('—');
    expect(formatExact(null)).toBe('not reported');
    expect(formatExact(1234)).toBe('1,234');
    expect(formatDuration(61_000)).toBe('1m 01s');
    expect(formatDuration(3_600_000)).toBe('1h 0m');
    expect(formatDateTime('not a date')).toBe('—');
    expect(formatDateTime(null)).toBe('—');
    expect(plural(1, 'run')).toBe('1 run');
    expect(plural(2, 'run')).toBe('2 runs');
    expect(plural(2, 'box', 'boxes')).toBe('2 boxes');
  });
});

describe('isolation invariants', () => {
  it('a run without isolation is offline, and each mode has its own word and explanation', { timeout: TIMEOUT }, () => {
    expect(runIsolationMode(null)).toBe('off');
    expect(runIsolationMode(undefined)).toBe('off');
    expect(runIsolationName(null)).toBeNull();
    expect(runIsolationMode({ mode: 'container', volume: 'v', image: 'i' })).toBe('container');
    expect(runIsolationName({ mode: 'container', volume: 'v', image: 'i' })).toBe('v');
    expect(runIsolationMode({ mode: 'sandbox', sandbox: 's' })).toBe('sandbox');
    expect(runIsolationName({ mode: 'sandbox', sandbox: 's' })).toBe('s');
    for (const mode of ['off', 'container', 'sandbox'] as const) {
      expect(ISOLATION_WORD[mode].length).toBeGreaterThan(0);
      expect(ISOLATION_EXPLAINED[mode].length).toBeGreaterThan(0);
    }
  });
});

describe('legacy document invariants', () => {
  const safe = fc.stringMatching(/^[a-z0-9 ._-]{0,12}$/);

  function documentOf(cards: Array<{ id: string; title: string; body: string; status?: string; parentId?: string | null; order?: number }>, title = 'Shelf'): LegacyDocument {
    return {
      title,
      cards: Object.fromEntries(
        cards.map((card, index) => [card.id, { id: card.id, title: card.title, body: card.body, status: card.status, parentId: card.parentId ?? null, order: card.order ?? index }])
      ),
    };
  }

  it('the imported chapter keeps every card’s id, status and text once, in the old document’s order', { timeout: TIMEOUT }, () => {
    const legacy = documentOf([
      { id: 'second', title: 'Second', body: 'Second body.' },
      { id: 'first', title: 'First', body: 'First body.', status: 'done' },
      { id: 'child', title: 'Child', body: 'Child body.', parentId: 'first' },
    ]);
    const markdown = legacyToMarkdown(legacy);
    for (const id of ['first', 'second', 'child']) expect(markdown.split(`card:id="${id}"`).length - 1).toBe(1);
    expect(markdown).toContain('status="done"');
    const chapter = parseChapter({ path: 'legacy.md', content: markdown });
    expect(chapter.sections.map((section) => section.id)).toEqual(['shelf', 'second', 'first', 'child']);
    expect(chapter.sections.find((section) => section.id === 'first')?.status).toBe('done');
    expect(chapter.content).toContain('First body.');
    expect(chapter.content).toContain('Child body.');
    expect(chapter.content).toContain('Second body.');
    const orphan = documentOf([{ id: 'lost', title: 'Lost', body: 'Lost body.', parentId: 'nowhere' }]);
    expect(parseChapter({ path: 'legacy.md', content: legacyToMarkdown(orphan) }).sections.map((section) => section.id)).toEqual(['shelf', 'lost']);
  });

  it('pendingLegacy offers a document once, and not after it has been handled or when storage fails', { timeout: TIMEOUT }, () => {
    const raw = JSON.stringify({ title: 'Shelf', cards: { one: { id: 'one', title: 'One', body: 'Body', parentId: null, order: 0 } } });
    const storage = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });
    expect(pendingLegacy(storage({ [LEGACY_KEY]: raw }))?.title).toBe('Shelf');
    expect(pendingLegacy(storage({ [LEGACY_KEY]: raw, [LEGACY_HANDLED_KEY]: '1' }))).toBeNull();
    expect(pendingLegacy(storage({}))).toBeNull();
    expect(
      pendingLegacy({
        getItem: () => {
          throw new Error('storage is off');
        },
      })
    ).toBeNull();
  });

  it('every card in a legacy document reaches the imported chapter once, a parent cycle broken at its first card in card order with the rest kept below it', () => {
    const cycle = documentOf([
      { id: 'a', title: 'A', body: 'A body.', parentId: 'b' },
      { id: 'b', title: 'B', body: 'B body.', parentId: 'a' },
      { id: 'c', title: 'C', body: 'C body.', parentId: 'a' },
    ]);
    const markdown = legacyToMarkdown(cycle);
    for (const id of ['a', 'b', 'c']) expect(markdown.split(`card:id="${id}"`).length - 1).toBe(1);
    const chapter = parseChapter({ path: 'legacy.md', content: markdown });
    expect(chapter.sections.map((section) => [section.id, section.level])).toEqual([
      ['shelf', 1],
      ['a', 2],
      ['b', 3],
      ['c', 3],
    ]);
    const self = documentOf([{ id: 'self', title: 'Self', body: 'Self body.', parentId: 'self' }]);
    expect(parseChapter({ path: 'legacy.md', content: legacyToMarkdown(self) }).sections.map((section) => section.id)).toEqual(['shelf', 'self']);
    const numbered = documentOf([
      { id: '10', title: 'Ten', body: '', parentId: '2', order: 0 },
      { id: '2', title: 'Two', body: '', parentId: '10', order: 1 },
      { id: 'child', title: 'Child', body: '', parentId: '2', order: 2 },
    ]);
    expect(parseChapter({ path: 'legacy.md', content: legacyToMarkdown(numbered) }).sections.map((section) => [section.id, section.level])).toEqual([
      ['shelf', 1],
      ['10', 2],
      ['2', 3],
      ['child', 4],
    ]);
    const inherited = documentOf([{ id: 'one', title: 'One', body: '', parentId: 'toString' }]);
    expect(parseChapter({ path: 'legacy.md', content: legacyToMarkdown(inherited) }).sections.map((section) => [section.id, section.level])).toEqual([
      ['shelf', 1],
      ['one', 2],
    ]);
  });

  it('a legacy document is read only when it is a JSON object of cards with a title, a body and an id', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(safe, safe, (title, body) => {
        const raw = JSON.stringify({ title, cards: { one: { id: 'one', title, body, parentId: null, order: 0 } } });
        const doc = parseLegacy(raw);
        expect(doc === null || (typeof doc.title === 'string' && Object.values(doc.cards).every((card) => typeof card.id === 'string' && typeof card.title === 'string' && typeof card.body === 'string'))).toBe(true);
        expect(parseLegacy('')).toBeNull();
        expect(parseLegacy('not json')).toBeNull();
        expect(parseLegacy('[]')).toBeNull();
        expect(parseLegacy(JSON.stringify({ title, cards: {} }))).toBeNull();
        expect(parseLegacy(JSON.stringify({ title, cards: { bad: { id: 1 } } }))).toBeNull();
        expect(parseLegacy(JSON.stringify({ title: 'Title', cards: { one: { id: 'one', title: '', body: '' } } }))).not.toBeNull();
      }),
      { numRuns: RUN_RUNS }
    );
  });
});

