import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { liveRuns, pathWithoutAgents, shareOf, startOf, sweepStaleRuns, workerCount, workerShare, type Identity } from '../../scripts/test-run.ts';

const made: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-test-run-'));
  made.push(dir);
  return dir;
}

function identities(known: Record<number, string>): Identity {
  return (pid) => known[pid] ?? null;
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

  it('counts only runs whose process is the one that registered, and forgets the others', () => {
    const registry = scratch();
    for (const name of ['101-aaaaaaaaaa', '102-bbbbbbbbbb', '103-cccccccccc', '104-dddddddddd', 'not-a-run']) writeFileSync(join(registry, name), '');
    const live = liveRuns(registry, identities({ 101: 'aaaaaaaaaa', 103: 'cccccccccc', 104: 'eeeeeeeeee' }));
    expect(live.sort()).toEqual(['101-aaaaaaaaaa', '103-cccccccccc']);
    expect(readdirSync(registry).sort()).toEqual(['101-aaaaaaaaaa', '103-cccccccccc']);
  });

  it('registers itself and shares the cores with the other live runs on the machine', () => {
    const base = scratch();
    const registry = join(base, 'sakuban-test-runs');
    mkdirSync(registry);
    writeFileSync(join(registry, '7-1111111111'), '');
    writeFileSync(join(registry, '8-2222222222'), '');
    const identity = identities({ 6: '0000000000', 7: '1111111111', 8: '3333333333' });
    expect(workerShare(base, 10, 6, identity)).toBe(4);
    expect(readdirSync(registry).sort()).toEqual(['6-0000000000', '7-1111111111']);
  });

  it('gives a run alone every core but one', () => {
    expect(workerShare(scratch(), 10, 6, identities({ 6: '0000000000' }))).toBe(9);
    expect(workerShare(scratch(), 1, 6, identities({ 6: '0000000000' }))).toBe(1);
  });

  it('knows a real process by its start, so a reused process id is not the same run', () => {
    const own = startOf(process.pid);
    expect(own).toMatch(/^[0-9a-f]{10}$/);
    expect(startOf(process.pid)).toBe(own);
    expect(startOf(2147483646)).toBeNull();
    expect(startOf(0)).toBeNull();
  });

  it('takes a number of workers or a share of the cores only when one is really given', () => {
    expect(workerCount(undefined, 4)).toBe(4);
    expect(workerCount('', 4)).toBe(4);
    expect(workerCount('  ', 4)).toBe(4);
    expect(workerCount('0', 4)).toBe(4);
    expect(workerCount('-2', 4)).toBe(4);
    expect(workerCount('two', 4)).toBe(4);
    expect(workerCount('3', 4)).toBe(3);
    expect(workerCount(' 12 ', 4)).toBe(12);
    expect(workerCount('50%', 4)).toBe('50%');
    expect(workerCount('0%', 4)).toBe(4);
  });
});

describe('the temporary folder of a test run', () => {
  it('is the run’s own folder, named for its process and its start, so whatever a test leaves there goes when the run ends', () => {
    expect(basename(realpathSync(tmpdir()))).toMatch(/^skr-\d+-[0-9a-f]{10}-/);
  });

  it('sweeps the folders of runs whose process has gone or been replaced, and nothing else', () => {
    const base = scratch();
    const names = ['skr-101-aaaaaaaaaa-Ab12Cd', 'skr-102-bbbbbbbbbb-Ef34Gh', 'skr-103-cccccccccc-Ij56Kl', 'sakuban-run-104-Mn78Op', 'sakuban-run-105-Qr90St', 'sakuban-test-xyzxyz', 'other'];
    for (const name of names) mkdirSync(join(base, name));
    const swept = sweepStaleRuns(base, identities({ 102: 'bbbbbbbbbb', 103: 'dddddddddd', 105: 'ffffffffff' }));
    expect(swept.sort()).toEqual(['sakuban-run-104-Mn78Op', 'skr-101-aaaaaaaaaa-Ab12Cd', 'skr-103-cccccccccc-Ij56Kl']);
    expect(readdirSync(base).sort()).toEqual(['other', 'sakuban-run-105-Qr90St', 'sakuban-test-xyzxyz', 'skr-102-bbbbbbbbbb-Ef34Gh']);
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
