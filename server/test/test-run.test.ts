import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { liveRuns, pathWithoutAgents, shareOf, sweepStaleRuns, workerShare } from '../../scripts/test-run.ts';

const made: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-test-run-'));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the cores a test run may use', () => {
  it('splits the budget between the runs that are alive, and never gives a run less than one worker', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 64 }), fc.integer({ min: 0, max: 64 }), (budget, runs) => {
        const share = shareOf(budget, runs);
        expect(share).toBeGreaterThanOrEqual(1);
        expect(share).toBeLessThanOrEqual(budget);
        if (runs >= 1 && runs <= budget) expect(share * runs).toBeLessThanOrEqual(budget);
      })
    );
  });

  it('counts only runs whose process is alive, and forgets the others', () => {
    const registry = scratch();
    for (const name of ['101', '102', '103', 'not-a-pid']) writeFileSync(join(registry, name), '');
    const alive = new Set([101, 103]);
    expect(liveRuns(registry, (pid) => alive.has(pid)).sort()).toEqual([101, 103]);
    expect(readdirSync(registry).sort()).toEqual(['101', '103']);
  });

  it('registers itself and shares the cores with the other live runs on the machine', () => {
    const base = scratch();
    const registry = join(base, 'sakuban-test-runs');
    mkdirSync(registry);
    writeFileSync(join(registry, String(process.ppid)), '');
    writeFileSync(join(registry, '2147483646'), '');
    expect(workerShare(base, 10, process.pid)).toBe(4);
    expect(readdirSync(registry).sort()).toEqual([String(process.pid), String(process.ppid)].sort());
  });

  it('gives a run alone every core but one', () => {
    const base = scratch();
    expect(workerShare(base, 10, process.pid)).toBe(9);
    expect(workerShare(scratch(), 1, process.pid)).toBe(1);
  });
});

describe('the temporary folder of a test run', () => {
  it('is the run’s own folder, so whatever a test leaves there goes when the run ends', () => {
    expect(basename(realpathSync(tmpdir()))).toMatch(/^sakuban-run-\d+-/);
  });

  it('sweeps the folders of runs whose process has gone, and nothing else', () => {
    const base = scratch();
    for (const name of ['sakuban-run-101-aaaaaa', 'sakuban-run-102-bbbbbb', 'sakuban-test-xyzxyz', 'other']) mkdirSync(join(base, name));
    const swept = sweepStaleRuns(base, (pid) => pid === 102);
    expect(swept).toEqual(['sakuban-run-101-aaaaaa']);
    expect(readdirSync(base).sort()).toEqual(['other', 'sakuban-run-102-bbbbbb', 'sakuban-test-xyzxyz']);
  });
});

describe('the programs a test can find', () => {
  it('mirrors only the folders that hold an agent program, leaving every other program in place', () => {
    const base = scratch();
    const plain = join(base, 'plain');
    const agents = join(base, 'agents');
    mkdirSync(plain);
    mkdirSync(agents);
    for (const name of ['git', 'node']) writeFileSync(join(plain, name), '');
    for (const name of ['claude', 'pi', 'git-lfs', 'codex', 'opencode']) writeFileSync(join(agents, name), '');
    const missing = join(base, 'missing');
    const path = pathWithoutAgents([plain, agents, missing].join(delimiter), join(base, 'mirrors')).split(delimiter);
    expect(path[0]).toBe(plain);
    expect(path[2]).toBe(missing);
    expect(path[1]).not.toBe(agents);
    expect(readdirSync(path[1])).toEqual(['git-lfs']);
    expect(existsSync(join(path[1], 'claude'))).toBe(false);
  });
});
