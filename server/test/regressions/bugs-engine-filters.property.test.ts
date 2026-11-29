// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyUsage, type Run } from '../../../src/core/types.ts';
import { repoInfo } from '../../git.ts';
import { createRunEngine } from '../../runs/engine.ts';
import { checkoutGuards, landResult } from '../../runs/places.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

const OPTIONS = { pollMs: 30, killGraceMs: 400 };

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function setup(): TestWorkspace {
  const ws = makeWorkspace();
  cleanups.push(ws.cleanup);
  return ws;
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-regression-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function driverNames(): fc.Arbitrary<string[]> {
  return fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9_-]{0,9}$/), { minLength: 0, maxLength: 4 });
}

function runOf(ws: TestWorkspace, id: string): Run {
  return {
    id,
    sectionRef: '01-intro#intro',
    sectionTitle: 'Intro',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'fake',
    agentLabel: 'Fake agent',
    agentVersion: null,
    model: 'fake',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    continuation: null,
    revision: 'rev',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'running',
    endReason: null,
    createdAt: '',
    startedAt: null,
    finishedAt: null,
    startCommit: ws.git('rev-parse', 'HEAD'),
    startBranch: 'main',
    baseCommit: ws.git('rev-parse', 'HEAD'),
    branch: `sakuban/intro-${id}`,
    worktreePath: join(ws.ctx.worktreeDir, id),
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
  };
}

describe('a commit from a sandbox cannot run the author’s filters, and every remote’s host is blocked (66f85cd)', () => {
  it('turns every filter driver the author configured off, and the submodule and file-system monitor settings with them', async () => {
    await fc.assert(
      fc.asyncProperty(driverNames(), async (names) => {
        const ws = setup();
        for (const name of names) {
          ws.git('config', `filter.${name}.smudge`, 'cat');
          ws.git('config', `filter.${name}.clean`, 'cat');
          ws.git('config', `filter.${name}.process`, 'cat');
          ws.git('config', `filter.${name}.required`, 'true');
        }
        const guards = await checkoutGuards(ws.root);
        const expected = [
          '-c', 'submodule.recurse=false',
          '-c', 'core.fsmonitor=false',
          ...[...names].sort().flatMap((name) => [
            '-c', `filter.${name}.smudge=`,
            '-c', `filter.${name}.clean=`,
            '-c', `filter.${name}.process=`,
            '-c', `filter.${name}.required=false`,
          ]),
        ];
        expect(guards).toEqual(expected);
      }),
      { numRuns: 4 }
    );
  });

  it('refuses a driver whose name cannot be written as a setting rather than leaving it on', async () => {
    const ws = setup();
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,6}=[a-z]{1,6}$/), async (name) => {
        ws.git('config', `filter.${name}.smudge`, 'cat');
        await expect(checkoutGuards(ws.root)).rejects.toThrow(/cannot be turned off/);
      }),
      { numRuns: 3 }
    );
  });

  it('checks out a sandbox commit that selects any driver without running that driver', async () => {
    const ws = setup();
    let n = 0;
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/), async (name) => {
        n++;
        const dir = scratch();
        const marker = join(dir, 'ran');
        ws.git('config', `filter.${name}.smudge`, `touch '${marker}' && cat`);
        ws.git('config', `filter.${name}.required`, 'true');
        const id = `20261119-${String(Date.now()).slice(-9)}-${`${n}`.padStart(6, '0')}`;
        const run = runOf(ws, id);
        execFileSync('git', ['worktree', 'add', '-q', '-b', run.branch!, run.worktreePath!, 'HEAD'], { cwd: ws.root });
        const clone = join(dir, 'clone');
        execFileSync('git', ['clone', '-q', ws.root, clone]);
        const inClone = (...args: string[]) => execFileSync('git', args, { cwd: clone, encoding: 'utf8' }).trim();
        inClone('config', 'user.name', 'Agent');
        inClone('config', 'user.email', 'agent@example.com');
        writeFileSync(join(clone, '.gitattributes'), `aa.txt filter=${name}\n`);
        writeFileSync(join(clone, 'aa.txt'), 'agent text\n');
        inClone('add', '-A');
        inClone('commit', '-q', '-m', 'agent: selects the driver');
        const bundle = join(dir, 'result.bundle');
        inClone('bundle', 'create', bundle, 'HEAD');
        const head = await landResult((await repoInfo(ws.root))!, run, { bundle });
        expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: run.worktreePath!, encoding: 'utf8' }).trim()).toBe(head);
        expect(execFileSync('git', ['show', 'HEAD:aa.txt'], { cwd: run.worktreePath!, encoding: 'utf8' })).toBe('agent text\n');
        expect(existsSync(marker)).toBe(false);
        execFileSync('git', ['worktree', 'remove', '--force', run.worktreePath!], { cwd: ws.root });
        ws.git('config', '--unset', `filter.${name}.smudge`);
        ws.git('config', '--unset', `filter.${name}.required`);
      }),
      { numRuns: 3 }
    );
  });
});

describe('turn the author’s filters off only where Sakuban lands work unasked (3a64917)', () => {
  it('applies a run’s work to the author’s index through the author’s own clean filter', async () => {
    const transforms = [
      { smudge: 'tr a-z A-Z', apply: (text: string) => text.toUpperCase() },
      { smudge: 'sed -e "s/[aeiou]/_/g"', apply: (text: string) => text.replace(/[aeiou]/g, '_') },
      { smudge: 'sed -e "s/line/LINE/g"', apply: (text: string) => text.replace(/line/g, 'LINE') },
    ];
    const ws = setup();
    const engine = await createRunEngine(ws.ctx, OPTIONS);
    cleanups.push(() => engine.close());
    const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
    await waitFor(() => finished(engine.get(run.id)), 'the run to end');
    await new Promise((resolve) => setTimeout(resolve, 80));
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const transform of transforms) {
          ws.git('config', 'filter.author.smudge', transform.smudge);
          ws.git('config', 'filter.author.clean', 'cat');
          ws.git('config', 'filter.author.required', 'true');
          writeFileSync(join(ws.root, '.gitattributes'), '*.txt filter=author\n');
          try {
            await engine.applyCode(run.id);
            expect(ws.read('notes.txt')).toBe(transform.apply('left uncommitted\n'));
            expect(ws.read('src/feature.txt')).toBe(transform.apply(`feature for ${run.id}\nline two\n`));
          } finally {
            rmSync(join(ws.root, '.gitattributes'), { force: true });
            ws.git('config', '--unset', 'filter.author.smudge');
            ws.git('config', '--unset', 'filter.author.clean');
            ws.git('config', '--unset', 'filter.author.required');
            ws.git('reset', '-q');
            rmSync(join(ws.root, 'notes.txt'), { force: true });
            rmSync(join(ws.root, 'src/feature.txt'), { force: true });
            await engine.setVerdict(run.id, { verdict: null });
          }
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});
