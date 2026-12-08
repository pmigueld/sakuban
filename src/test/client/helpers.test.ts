import { describe, it, expect } from 'bun:test';
import { Run, SpecFileData, buildWorkspace, compileContext, emptyUsage, hashText } from '../../core';
import { formatAgo, formatCost, formatDuration, formatExact, formatTokens, plural } from '../../lib/format';
import { groupRunsByRef, isActive, runDurationMs, runLabel, staleness, sumTokens } from '../../lib/runs';
import { peakTokens, unionFiles } from '../../features/compare/CompareView';
import { wikilinksToMarkdown } from '../../features/document/Markdown';
import { linkQueryAt, matchSections } from '../../features/document/sectionLinks';
import { parseUnifiedDiff, wordChanges } from '../../features/runs/DiffView';
import { runDrift } from '../../features/runs/RunBits';
import { plainLine, searchSpec } from '../../features/shell/QuickSwitcher';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const SPEC = [
  file('01-engine.md', '# Engine\n\nIntro.\n\n## Runs\n\nA run uses a **worktree** per model.\n\n## Usage\n\nTokens are counted.'),
  file('02-interface.md', '# Interface\n\n## Runs\n\nThe runs tab.\n\n## Margin\n\n| Tab | Shows |\n| --- | --- |\n| Runs | every worktree |'),
];

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'r1',
    sectionRef: '01-engine#runs',
    sectionTitle: 'Runs',
    scope: 'slice',
    coveredRefs: ['01-engine#runs'],
    agentId: 'claude',
    agentLabel: 'Claude Code',
    agentVersion: '2.1.322',
    model: 'fable',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: 'x',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'succeeded',
    endReason: 'completed',
    createdAt: '2026-11-14T01:00:00.000Z',
    startedAt: '2026-11-14T01:00:01.000Z',
    finishedAt: '2026-11-14T01:02:15.000Z',
    startCommit: 'a'.repeat(40),
    startBranch: 'main',
    baseCommit: 'a'.repeat(40),
    branch: 'sakuban/runs-r1',
    worktreePath: '/tmp/wt/r1',
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: 0,
    ...overrides,
  };
}

describe('format', () => {
  it('abbreviates token counts and keeps unknown distinct from zero', () => {
    expect(formatTokens(null)).toBe('—');
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(942)).toBe('942');
    expect(formatTokens(1000)).toBe('1k');
    expect(formatTokens(12345)).toBe('12.3k');
    expect(formatTokens(56742)).toBe('56.7k');
    expect(formatTokens(123456)).toBe('123k');
    expect(formatTokens(1234567)).toBe('1.23M');
    expect(formatExact(56742)).toBe('56,742');
    expect(formatExact(null)).toBe('not reported');
  });

  it('formats cost, duration and age', () => {
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0)).toBe('$0');
    expect(formatCost(0.0038)).toBe('<$0.01');
    expect(formatCost(0.427)).toBe('$0.43');
    expect(formatCost(42.31)).toBe('$42.3');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(134_000)).toBe('2m 14s');
    expect(formatDuration(3_780_000)).toBe('1h 3m');
    expect(formatDuration(null)).toBe('—');
    const now = Date.parse('2026-11-14T12:00:00Z');
    expect(formatAgo('2026-11-14T11:59:40Z', now)).toBe('just now');
    expect(formatAgo('2026-11-14T11:48:00Z', now)).toBe('12 min ago');
    expect(formatAgo('2026-11-14T09:00:00Z', now)).toBe('3 h ago');
    expect(formatAgo('2026-11-11T12:00:00Z', now)).toBe('3 d ago');
    expect(formatAgo(null, now)).toBe('—');
    expect(plural(1, 'run')).toBe('1 run');
    expect(plural(2, 'run')).toBe('2 runs');
  });
});

describe('run helpers', () => {
  it('labels, times and groups runs', () => {
    const run = makeRun({ effort: 'high' });
    expect(runLabel(run)).toBe('Claude Code · fable · high');
    expect(runDurationMs(run)).toBe(134_000);
    expect(runDurationMs(makeRun({ startedAt: null }))).toBeNull();
    expect(isActive(makeRun({ status: 'running' }))).toBe(true);
    expect(isActive(run)).toBe(false);

    const older = makeRun({ id: 'r0', createdAt: '2026-11-13T00:00:00.000Z' });
    const other = makeRun({ id: 'r2', sectionRef: '01-engine#usage' });
    const groups = groupRunsByRef([older, other, run]);
    expect(groups.get('01-engine#runs')?.map((r) => r.id)).toEqual(['r1', 'r0']);
    expect(groups.get('01-engine#usage')?.map((r) => r.id)).toEqual(['r2']);
  });

  it('sums token counts without turning unknown into zero', () => {
    const a = makeRun({ usage: { ...emptyUsage(), inputTokens: 100, outputTokens: 20, cacheReadTokens: 5000, costUsd: 0.5 } });
    const b = makeRun({ usage: { ...emptyUsage(), inputTokens: 50, outputTokens: 5 } });
    expect(sumTokens([a, b])).toEqual({
      inputTokens: 150,
      outputTokens: 25,
      cacheReadTokens: 5000,
      cacheWriteTokens: null,
      reasoningTokens: null,
      costUsd: 0.5,
    });
    expect(sumTokens([]).inputTokens).toBeNull();
  });

  it('knows when the specification has moved on since a run', () => {
    const spec = buildWorkspace(SPEC);
    const context = compileContext(spec, '01-engine#runs', 'slice')!;
    const run = makeRun({ revision: context.revision, contextParts: context.parts });
    expect(staleness(spec, run)).toBe('current');
    expect(runDrift(spec, run).kind).toBe('current');

    const edited = buildWorkspace([file('01-engine.md', SPEC[0].content.replace('per model', 'per run')), SPEC[1]]);
    expect(staleness(edited, run)).toBe('stale');
    expect(runDrift(edited, run)).toEqual({ kind: 'stale', text: 'Changed since this run: the section itself.' });

    const ancestorEdited = buildWorkspace([file('01-engine.md', SPEC[0].content.replace('Intro.', 'A new intro.')), SPEC[1]]);
    expect(runDrift(ancestorEdited, run).text).toBe('Changed since this run: 1 piece of its context.');

    const gone = buildWorkspace([SPEC[1]]);
    expect(staleness(gone, run)).toBe('orphaned');
    expect(runDrift(gone, run).kind).toBe('orphaned');
  });
});

describe('compare helpers', () => {
  const change = (path: string, added = 1) => ({ path, status: 'modified' as const, added, removed: 0, binary: false });
  const outcome = (paths: string[]) => ({ summary: null, commits: [], files: paths.map((p) => change(p)), specFiles: [], added: paths.length, removed: 0, headCommit: null });

  it('finds the peak of each count across runs', () => {
    const peak = peakTokens([
      makeRun({ usage: { ...emptyUsage(), inputTokens: 10, outputTokens: 900 } }),
      makeRun({ usage: { ...emptyUsage(), inputTokens: 40, outputTokens: 100, cacheReadTokens: 7 } }),
    ]);
    expect(peak).toMatchObject({ inputTokens: 40, outputTokens: 900, cacheReadTokens: 7, cacheWriteTokens: null });
  });

  it('lists every file changed by any run, with who changed it', () => {
    const files = unionFiles([
      makeRun({ id: 'a', outcome: outcome(['src/b.ts', 'src/a.ts']) }),
      makeRun({ id: 'b', outcome: outcome(['src/a.ts']) }),
      makeRun({ id: 'c', outcome: null }),
    ]);
    expect(files.map((f) => [f.path, Object.keys(f.byRun)])).toEqual([
      ['src/a.ts', ['a', 'b']],
      ['src/b.ts', ['a']],
    ]);
  });
});

describe('search', () => {
  const spec = buildWorkspace(SPEC);

  it('lists chapters when nothing is typed', () => {
    expect(searchSpec(spec, '').map((h) => [h.kind, h.title])).toEqual([
      ['chapter', 'Engine'],
      ['chapter', 'Interface'],
    ]);
  });

  it('ranks titles before text and tells same-titled sections apart by chapter', () => {
    const hits = searchSpec(spec, 'runs');
    expect(hits.map((h) => [h.kind, h.ref, h.chapter])).toEqual([
      ['section', '01-engine#runs', 'Engine'],
      ['section', '02-interface#runs', 'Interface'],
      ['text', '02-interface#margin', 'Interface'],
    ]);
  });

  it('finds text inside sections and shows the matching line without markup', () => {
    const hits = searchSpec(spec, 'worktree');
    expect(hits.map((h) => [h.ref, h.context])).toEqual([
      ['01-engine#runs', 'A run uses a worktree per model.'],
      ['02-interface#margin', 'Runs · every worktree'],
    ]);
  });

  it('strips markdown from a line', () => {
    expect(plainLine('- **Delta**: every `change` is tied [[03-x#runs|to a run]].')).toBe('Delta: every change is tied to a run.');
    expect(plainLine('> 2. quoted <!-- note --> text')).toBe('quoted text');
    expect(plainLine('| Run | One model |')).toBe('Run · One model');
  });
});

describe('link completion', () => {
  const sections = buildWorkspace(SPEC).sections;

  it('finds the link being typed at the caret', () => {
    expect(linkQueryAt('See [[ru', 8)).toEqual({ start: 4, text: 'ru' });
    expect(linkQueryAt('See [[', 6)).toEqual({ start: 4, text: '' });
    expect(linkQueryAt('See [[runs]] and more', 21)).toBeNull();
    expect(linkQueryAt('See [[a|b', 9)).toBeNull();
    expect(linkQueryAt('[[open\nnext line', 16)).toBeNull();
    expect(linkQueryAt('no link here', 5)).toBeNull();
  });

  it('offers sections whose title starts with the text first', () => {
    expect(matchSections(sections, 'us').map((s) => s.ref)).toEqual(['01-engine#usage']);
    expect(matchSections(sections, 'in').map((s) => s.ref)).toEqual(['02-interface#interface', '01-engine#engine', '02-interface#margin']);
    expect(matchSections(sections, '', 3)).toHaveLength(3);
    expect(matchSections(sections, 'zzz')).toEqual([]);
  });
});

describe('wikilinksToMarkdown', () => {
  it('turns wikilinks into links the renderer understands', () => {
    expect(wikilinksToMarkdown('See [[03-execution#runs|the runs]].')).toBe('See [the runs](#wiki?c=03-execution&s=runs).');
    expect(wikilinksToMarkdown('See [[#usage]].')).toBe('See [#usage](#wiki?s=usage&auto=1).');
    expect(wikilinksToMarkdown('See [[05-server]].')).toBe('See [05-server](#wiki?c=05-server&auto=1).');
  });

  it('leaves code and ordinary text alone', () => {
    const text = ['Inline `[[#a]]` stays.', '```', '[[#b]]', '```', 'Empty [[]] stays.'].join('\n');
    expect(wikilinksToMarkdown(text)).toBe(text);
  });

  it('escapes a backslash in a label so it cannot swallow the closing bracket', () => {
    expect(wikilinksToMarkdown('[[#a|C:\\dir\\]]')).toBe('[C:\\\\dir\\\\](#wiki?s=a)');
  });
});

describe('parseUnifiedDiff', () => {
  const DIFF = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,3 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    ' export { a, b };',
    '\\ No newline at end of file',
    'diff --git a/logo.png b/logo.png',
    'new file mode 100644',
    'Binary files /dev/null and b/logo.png differ',
    '',
  ].join('\n');

  it('classifies lines and drops git bookkeeping', () => {
    expect(parseUnifiedDiff(DIFF).map((l) => [l.kind, l.text])).toEqual([
      ['file', 'src/a.ts'],
      ['hunk', '@@ -1,3 +1,3 @@'],
      ['context', ' const a = 1;'],
      ['del', '-const b = 2;'],
      ['add', '+const b = 3;'],
      ['context', ' export { a, b };'],
      ['meta', '\\ No newline at end of file'],
      ['file', 'logo.png'],
      ['meta', 'new file mode 100644'],
      ['meta', 'Binary files /dev/null and b/logo.png differ'],
    ]);
  });

  it('does not mistake removed or added lines that look like headers', () => {
    const tricky = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '--- not a header', '+++ not a header either'].join('\n');
    expect(parseUnifiedDiff(tricky).map((l) => l.kind)).toEqual(['file', 'hunk', 'del', 'add']);
  });

  it('returns nothing for an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('wordChanges', () => {
  it('marks only the words that changed in a long line of prose', () => {
    const before = 'Surrounding spaces in the name are removed.';
    const after = 'Surrounding spaces in the name are removed. A name longer than 20 characters is cut.';
    const changes = wordChanges(before, after);
    expect(changes.filter((c) => c.kind === 'del')).toEqual([]);
    expect(changes.filter((c) => c.kind === 'add').map((c) => c.text).join('')).toBe(' A name longer than 20 characters is cut.');
    expect(changes.map((c) => c.text).join('')).toBe(after);
  });

  it('shows a replaced word as a removal and an addition', () => {
    expect(wordChanges('returns Hello', 'returns Goodbye')).toEqual([
      { kind: 'same', text: 'returns ' },
      { kind: 'del', text: 'Hello' },
      { kind: 'add', text: 'Goodbye' },
    ]);
  });
});
