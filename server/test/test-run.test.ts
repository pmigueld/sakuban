import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { DEFAULT_FILE_MB, affectedTests, cgroupLimitPaths, diagnostics, domTests, effectiveMemoryMb, lastCount, liveRuns, memoryBudgetMb, nextAdmitted, parseMountinfo, parseTestArgs, pathWithoutAgents, recordStart, recordedStart, sameRun, selectTests, shareOf, startOf, sweepStaleRuns, workerCount, workerShare, type Alive, type Identity } from '../../scripts/test-run.ts';

const made: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-test-run-'));
  made.push(dir);
  return dir;
}

function identities(known: Record<number, string | null>): Identity {
  return (pid) => known[pid] ?? null;
}

function living(pids: number[]): Alive {
  return (pid) => pids.includes(pid);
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

  it('counts only runs whose process is still the one that registered, and forgets the others', () => {
    const registry = scratch();
    for (const name of ['101-aaaaaaaaaa', '102-bbbbbbbbbb', '103-cccccccccc', '104-dddddddddd', '105-unknown', '106-ffffffffff', 'not-a-run']) writeFileSync(join(registry, name), '');
    const live = liveRuns(registry, living([101, 103, 104, 105, 106]), identities({ 101: 'aaaaaaaaaa', 103: 'cccccccccc', 104: 'eeeeeeeeee', 105: 'gggggggggg', 106: null }));
    expect(live.sort()).toEqual(['101-aaaaaaaaaa', '103-cccccccccc', '105-unknown', '106-ffffffffff']);
    expect(readdirSync(registry).sort()).toEqual(['101-aaaaaaaaaa', '103-cccccccccc', '105-unknown', '106-ffffffffff']);
  });

  it('takes a living process whose start cannot be read for the run that registered, and a reused id for another', () => {
    expect(sameRun(7, 'aaaaaaaaaa', living([7]), identities({ 7: 'aaaaaaaaaa' }))).toBe(true);
    expect(sameRun(7, 'aaaaaaaaaa', living([7]), identities({ 7: 'bbbbbbbbbb' }))).toBe(false);
    expect(sameRun(7, 'aaaaaaaaaa', living([7]), identities({ 7: null }))).toBe(true);
    expect(sameRun(7, null, living([7]), identities({ 7: 'bbbbbbbbbb' }))).toBe(true);
    expect(sameRun(7, 'unknown', living([7]), identities({ 7: 'bbbbbbbbbb' }))).toBe(true);
    expect(sameRun(7, 'aaaaaaaaaa', living([]), identities({ 7: 'aaaaaaaaaa' }))).toBe(false);
  });

  it('registers itself and shares the cores with the other live runs on the machine', () => {
    const base = scratch();
    const registry = join(base, 'sakuban-test-share');
    mkdirSync(registry);
    writeFileSync(join(registry, '7-1111111111'), '');
    writeFileSync(join(registry, '8-2222222222'), '');
    const identity = identities({ 6: '0000000000', 7: '1111111111', 8: '3333333333' });
    expect(workerShare(base, 10, 6, living([6, 7, 8]), identity)).toBe(4);
    expect(readdirSync(registry).sort()).toEqual(['6-0000000000', '7-1111111111']);
  });

  it('gives a run alone every core but one, and registers even when its start cannot be read', () => {
    expect(workerShare(scratch(), 10, 6, living([6]), identities({ 6: '0000000000' }))).toBe(9);
    expect(workerShare(scratch(), 1, 6, living([6]), identities({ 6: '0000000000' }))).toBe(1);
    const base = scratch();
    expect(workerShare(base, 10, 6, living([6]), identities({}))).toBe(9);
    expect(readdirSync(join(base, 'sakuban-test-share'))).toEqual(['6-unknown']);
  });

  it('knows a real process by its start, the same whatever the timezone or language it is asked in', () => {
    let psAnswers = true;
    try {
      execFileSync('ps', ['-o', 'pid=', '-p', String(process.pid)], { stdio: 'ignore' });
    } catch {
      psAnswers = false;
    }
    const own = startOf(process.pid);
    if (!psAnswers) {
      expect(own).toBeNull();
      return;
    }
    expect(own).toMatch(/^[0-9a-f]{10}$/);
    const saved = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
    try {
      for (const [tz, lang] of [['America/New_York', 'de_DE.UTF-8'], ['Asia/Tokyo', 'ja_JP.UTF-8'], ['Pacific/Kiritimati', 'fr_FR.UTF-8'], ['UTC', 'C']]) {
        process.env.TZ = tz;
        process.env.LC_ALL = lang;
        process.env.LANG = lang;
        expect(startOf(process.pid)).toBe(own);
      }
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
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
  it('is the run’s own short folder, which records its start, so whatever a test leaves there goes when the run ends', () => {
    const root = realpathSync(tmpdir());
    expect(basename(root)).toMatch(/^skt-\d+-[A-Za-z0-9]{6}$/);
    expect(readFileSync(join(root, '.start'), 'utf8')).toMatch(/^([0-9a-f]{10}|unknown)$/);
  });

  it('sweeps the folders of runs whose process has gone or been replaced, and nothing else', () => {
    const base = scratch();
    const names = ['skt-101-Ab12Cd', 'skt-102-Ef34Gh', 'skt-103-Ij56Kl', 'skt-104-Mn78Op', 'skt-105-Qr90St', 'skr-106-1111111111-Uv12Wx', 'skr-107-Yz34Ab', 'sakuban-run-108-Cd56Ef', 'sakuban-run-109-Gh78Ij', 'sakuban-test-xyzxyz', 'other'];
    for (const name of names) mkdirSync(join(base, name));
    writeFileSync(join(base, 'skt-101-Ab12Cd', '.start'), 'aaaaaaaaaa');
    writeFileSync(join(base, 'skt-102-Ef34Gh', '.start'), 'bbbbbbbbbb');
    writeFileSync(join(base, 'skt-103-Ij56Kl', '.start'), 'cccccccccc');
    writeFileSync(join(base, 'skt-105-Qr90St', '.start'), 'unknown');
    const swept = sweepStaleRuns(base, living([102, 103, 104, 105, 107, 109]), identities({ 102: 'bbbbbbbbbb', 103: 'dddddddddd', 104: 'eeeeeeeeee', 105: null, 107: 'gggggggggg', 109: 'ffffffffff' }));
    expect(swept.sort()).toEqual(['sakuban-run-108-Cd56Ef', 'skr-106-1111111111-Uv12Wx', 'skt-101-Ab12Cd', 'skt-103-Ij56Kl']);
    expect(readdirSync(base).sort()).toEqual(['other', 'sakuban-run-109-Gh78Ij', 'sakuban-test-xyzxyz', 'skr-107-Yz34Ab', 'skt-102-Ef34Gh', 'skt-104-Mn78Op', 'skt-105-Qr90St']);
  });
});

describe('the start a run records in its folder', () => {
  it('is read only when it is whole, so a start being written never makes a living run look replaced', () => {
    const base = scratch();
    for (const [name, text] of [['skt-103-Ij56Kl', 'aaaa'], ['skt-104-Mn78Op', 'unk'], ['skt-105-Qr90St', ''], ['skt-106-Uv12Wx', 'bbbbbbbbbb'], ['skt-107-Yz34Ab', 'ccccccccccX']]) {
      mkdirSync(join(base, name));
      writeFileSync(join(base, name, '.start'), text);
    }
    expect(recordedStart(join(base, 'skt-103-Ij56Kl'))).toBeNull();
    expect(recordedStart(join(base, 'skt-104-Mn78Op'))).toBeNull();
    expect(recordedStart(join(base, 'skt-106-Uv12Wx'))).toBe('bbbbbbbbbb');
    const swept = sweepStaleRuns(base, living([103, 104, 105, 106, 107]), identities({ 103: 'aaaaaaaaaa', 104: 'aaaaaaaaaa', 105: 'aaaaaaaaaa', 106: 'dddddddddd', 107: 'cccccccccc' }));
    expect(swept).toEqual(['skt-106-Uv12Wx']);
  });

  it('is written whole, leaving no partial file behind', () => {
    const folder = scratch();
    recordStart(folder, 'eeeeeeeeee');
    recordStart(folder, 'unknown');
    expect(readdirSync(folder)).toEqual(['.start']);
    expect(recordedStart(folder)).toBe('unknown');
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

  it('hides an agent program whatever the case of its name, as macOS finds it in any case', () => {
    const base = scratch();
    const agents = join(base, 'agents');
    mkdirSync(agents);
    for (const name of ['CLAUDE', 'Codex', 'git']) writeFileSync(join(agents, name), '');
    const [mirror] = pathWithoutAgents(agents, join(base, 'mirrors')).split(delimiter);
    expect(mirror).not.toBe(agents);
    expect(readdirSync(mirror)).toEqual(['git']);
  });

  it('drops empty and relative folders, which a shell would search in the folder it runs in', () => {
    const base = scratch();
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect(pathWithoutAgents(['', '.', 'bin', plain, ''].join(delimiter), join(base, 'mirrors'))).toBe(plain);
  });
});

function repository(files: Record<string, string>): string {
  const root = scratch();
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first');
  return root;
}

describe('the test files a run selects', () => {
  it('takes a path that names a test file as that file alone, and anything else as part of a path', () => {
    const tests = ['server/test/a.test.ts', 'server/test/a.test.ts.extra.test.ts', 'src/test/b.test.ts'];
    expect(selectTests('/repo', tests, ['./server/test/a.test.ts'])).toEqual(['server/test/a.test.ts']);
    expect(selectTests('/repo', tests, ['a.test'])).toEqual(['server/test/a.test.ts', 'server/test/a.test.ts.extra.test.ts']);
    expect(selectTests('/repo', tests, [])).toEqual(tests);
  });

  it('keeps the value of an option with its option, so a pattern is never taken for a path', () => {
    const args = parseTestArgs(['--', '--test-name-pattern', 'alpha', './a.test.ts', '-t', 'beta', '--bail', '--changed=main', '--parallel=4']);
    expect(args.filters).toEqual(['./a.test.ts']);
    expect(args.passed).toEqual(['--test-name-pattern', 'alpha', '-t', 'beta', '--bail']);
    expect(args.changed).toBe('main');
    expect(args.bail).toBe(1);
    const spaced = parseTestArgs(['--changed', 'origin/develop', '--bail', '2', 'server/test/a.test.ts'], (token) => token === 'origin/develop');
    expect(spaced.changed).toBe('origin/develop');
    expect(spaced.passed).toEqual(['--bail=2']);
    expect(spaced.bail).toBe(2);
    expect(parseTestArgs(['--bail=3']).bail).toBe(3);
    expect(parseTestArgs([]).bail).toBeUndefined();
    expect(spaced.filters).toEqual(['server/test/a.test.ts']);
    expect(parseTestArgs(['--changed', 'server/test/a.test.ts']).filters).toEqual(['server/test/a.test.ts']);
  });

  it('runs a test that reaches a changed file through an import cycle', () => {
    const root = repository({
      'src/a.ts': "import './b.ts';\nimport './changed.ts';\n",
      'src/b.ts': "import './a.ts';\n",
      'src/changed.ts': 'export const x = 1;\n',
      'src/test/a.test.ts': "import '../a.ts';\n",
      'src/test/b.test.ts': "import '../b.ts';\n",
      'src/test/other.test.ts': 'export {};\n',
    });
    writeFileSync(join(root, 'src/changed.ts'), 'export const x = 2;\n');
    expect(affectedTests(root, ['src/test/a.test.ts', 'src/test/b.test.ts', 'src/test/other.test.ts'], 'HEAD')).toEqual(['src/test/a.test.ts', 'src/test/b.test.ts']);
  });

  it('follows an import written as a template into every file of the folder it names', () => {
    const root = repository({ 'src/lib/dep.ts': 'export const x = 1;\n', 'src/lib/other.ts': 'export const y = 1;\n', 'src/test/loads.test.ts': 'const name = "dep";\nawait import(`../lib/${name}.ts`);\n' });
    writeFileSync(join(root, 'src/lib/dep.ts'), 'export const x = 2;\n');
    expect(affectedTests(root, ['src/test/loads.test.ts'], 'HEAD')).toEqual(['src/test/loads.test.ts']);
  });

  it('follows a template import through the @/ alias into the folder it names', () => {
    const root = repository({ 'src/lib/dep.ts': 'export const x = 1;\n', 'src/test/aliased.test.ts': 'const name = "dep";\nawait import(`@/src/lib/${name}.ts`);\n' });
    writeFileSync(join(root, 'src/lib/dep.ts'), 'export const x = 2;\n');
    expect(affectedTests(root, ['src/test/aliased.test.ts'], 'HEAD')).toEqual(['src/test/aliased.test.ts']);
  });

  it('runs a test whose import was deleted, though the import no longer resolves', () => {
    const root = repository({ 'src/gone.ts': 'export const x = 1;\n', 'src/test/uses.test.ts': "import '../gone.ts';\n", 'src/test/other.test.ts': 'export {};\n' });
    rmSync(join(root, 'src/gone.ts'));
    expect(affectedTests(root, ['src/test/other.test.ts', 'src/test/uses.test.ts'], 'HEAD')).toEqual(['src/test/uses.test.ts']);
  });

  it('runs every test when the runner or its configuration changes, and every DOM test when the DOM setup changes', () => {
    const root = repository({ 'bunfig.toml': '', 'src/test/setup.ts': '', 'src/test/view.test.tsx': 'export {};\n', 'server/test/api.test.ts': 'export {};\n' });
    const tests = ['server/test/api.test.ts', 'src/test/view.test.tsx'];
    const dom = domTests(root, tests);
    writeFileSync(join(root, 'src/test/setup.ts'), 'export {};\n');
    expect(affectedTests(root, tests, 'HEAD', (test) => dom.has(test))).toEqual(['src/test/view.test.tsx']);
    writeFileSync(join(root, 'bunfig.toml'), '[test]\n');
    expect(affectedTests(root, tests, 'HEAD', (test) => dom.has(test))).toEqual(tests);
  });
});

describe('what a file’s run reports', () => {
  it('counts the totals Bun prints last, not a number a test logged', () => {
    const output = 'bun test v1.4.4 (x)\n\nsrc/test/a.test.ts:\n12 pass\n(pass) one [1.00ms]\n\n 1 pass\n 0 fail\nRan 1 test across 1 file. [5.00ms]\n';
    expect(lastCount(output, 'pass')).toBe(1);
    expect(lastCount(output, 'fail')).toBe(0);
    expect(diagnostics(output, 'src/test/a.test.ts').trim()).toBe('12 pass');
  });

  it('counts the failures of a file Bun bailed out of, which prints no fail total', () => {
    expect(lastCount('src/test/a.test.ts:\n(fail) one [1.00ms]\n(fail) two [1.00ms]\nBailed out after 2 failures\nRan 2 tests across 1 file. [5.00ms]\n', 'fail')).toBe(2);
    expect(lastCount('Bailed out after 1 failure\n', 'fail')).toBe(1);
    expect(lastCount('src/test/a.test.ts:\n 1 fail\n(fail) one [1.00ms]\n(fail) two [1.00ms]\nBailed out after 2 failures\n', 'fail')).toBe(2);
  });

  it('keeps what a test printed that only looks like Bun’s report', () => {
    const stderr = 'bun test v1.4.4 (x)\n\nsrc/test/a.test.ts:\nworker.test.ts:\n(pass) true diagnostic\n(pass) one [1.00ms]\n\n 1 pass\n 0 fail\nRan 1 test across 1 file. [5.00ms]\n';
    expect(diagnostics(stderr, 'src/test/a.test.ts').trim().split('\n')).toEqual(['worker.test.ts:', '(pass) true diagnostic']);
  });
});

describe('the memory a test run may use', () => {
  it('gives each live run an equal part of a share of the machine’s memory, and never less than one file’s worth', () => {
    expect(memoryBudgetMb(undefined, 16_384, 1)).toBe(6553);
    expect(memoryBudgetMb(undefined, 16_384, 4)).toBe(1638);
    expect(memoryBudgetMb(undefined, 2_048, 8)).toBe(DEFAULT_FILE_MB);
    expect(memoryBudgetMb(' 900 ', 16_384, 1)).toBe(900);
    expect(memoryBudgetMb('lots', 16_384, 2)).toBe(3276);
  });

  it('starts the next file that fits beside the files running, and always one file when none runs', () => {
    const expected = (file: string) => ({ big: 2_000, mid: 600, small: 200 })[file] ?? DEFAULT_FILE_MB;
    expect(nextAdmitted(['big', 'small'], [], 4, 1_000, expected)).toBe(0);
    expect(nextAdmitted(['big', 'mid', 'small'], [300], 4, 1_000, expected)).toBe(1);
    expect(nextAdmitted(['big', 'mid'], [600], 4, 1_000, expected)).toBe(-1);
    expect(nextAdmitted(['small'], [200, 200], 2, 10_000, expected)).toBe(-1);
    expect(nextAdmitted([], [], 2, 10_000, expected)).toBe(-1);
  });

  it('takes the machine’s memory when no container limit is set, whether cgroup v2 says max or v1 a value beyond any memory', () => {
    expect(effectiveMemoryMb(16_384, ['max\n', undefined])).toBe(16_384);
    expect(effectiveMemoryMb(16_384, [undefined, '9223372036854771712\n'])).toBe(16_384);
  });

  it('takes a container limit below the machine’s memory, in either cgroup version, and sizes the budget from it', () => {
    expect(effectiveMemoryMb(16_384, ['2147483648\n', undefined])).toBe(2_048);
    expect(effectiveMemoryMb(16_384, [undefined, '1073741824'])).toBe(1_024);
    expect(memoryBudgetMb(undefined, effectiveMemoryMb(16_384, ['4294967296\n', undefined]), 1)).toBe(1_638);
  });

  it('ignores a limit above the machine’s memory, and a file that is unreadable or unparsable', () => {
    expect(effectiveMemoryMb(2_048, ['17179869184', null])).toBe(2_048);
    expect(effectiveMemoryMb(4_096, ['garbage', null])).toBe(4_096);
    expect(effectiveMemoryMb(4_096, [])).toBe(4_096);
  });

  it('lists the limit files of a cgroup v2 process and of each ancestor, so a parent’s cap is read past an unlimited leaf', () => {
    const paths = cgroupLimitPaths('0::/user.slice/app.slice/scope.scope\n');
    expect(paths).toEqual([
      '/sys/fs/cgroup/user.slice/app.slice/scope.scope/memory.max',
      '/sys/fs/cgroup/user.slice/app.slice/memory.max',
      '/sys/fs/cgroup/user.slice/memory.max',
      '/sys/fs/cgroup/memory.max',
    ]);
    const files: Record<string, string> = { [paths[0]]: 'max\n', [paths[1]]: '4294967296\n' };
    expect(effectiveMemoryMb(16_384, paths.map((path) => files[path]))).toBe(4_096);
  });

  it('lists the limit files of a cgroup v1 process under the memory controller, also when controllers are combined', () => {
    expect(cgroupLimitPaths('5:cpu,memory:/x/y\n4:cpuset:/\n')).toEqual([
      '/sys/fs/cgroup/memory/x/y/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/x/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes',
    ]);
  });

  it('lists only the root limit file for the root cgroup', () => {
    expect(cgroupLimitPaths('0::/\n')).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('4:memory:/\n')).toEqual(['/sys/fs/cgroup/memory/memory.limit_in_bytes']);
  });

  it('falls back to the two fixed limit files for text it cannot parse', () => {
    const fallback = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];
    expect(cgroupLimitPaths('')).toEqual(fallback);
    expect(cgroupLimitPaths('garbage\nno colons here\n')).toEqual(fallback);
  });

  it('lists both walks on a hybrid host, which names its v1 controllers and its v2 path together', () => {
    const paths = cgroupLimitPaths('12:memory:/legacy/app\n0::/user.slice/scope.scope\n');
    expect(paths).toEqual([
      '/sys/fs/cgroup/memory/legacy/app/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/legacy/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes',
      '/sys/fs/cgroup/user.slice/scope.scope/memory.max',
      '/sys/fs/cgroup/user.slice/memory.max',
      '/sys/fs/cgroup/memory.max',
    ]);
    const files: Record<string, string> = { '/sys/fs/cgroup/memory/legacy/memory.limit_in_bytes': '2147483648\n', '/sys/fs/cgroup/user.slice/memory.max': '4294967296\n' };
    expect(effectiveMemoryMb(16_384, paths.map((path) => files[path]))).toBe(2_048);
  });

  it('parses each mount line of mountinfo, with or without optional fields, and decodes the escaped spaces in its paths', () => {
    const mounts = parseMountinfo(`${HOST_V2_MOUNT}\n${HOST_SD_MOUNT}\n${V1_MEMORY_MOUNT}\nnot a mount line\n`);
    expect(mounts).toEqual([
      { root: '/', point: '/sys/fs/cgroup', fstype: 'cgroup2', superOptions: ['rw', 'seclabel', 'nsdelegate', 'memory_recursiveprot', 'memory_hugetlb_accounting'] },
      { root: '/', point: '/run/media/pmigueld/SD Archive', fstype: 'ext4', superOptions: ['rw', 'lazytime', 'seclabel', 'errors=remount-ro'] },
      { root: '/', point: '/cgroups/mem', fstype: 'cgroup', superOptions: ['rw', 'memory'] },
    ]);
    expect(parseMountinfo(REMAPPED_V2_MOUNT)).toEqual([{ root: '/docker/job', point: '/sys/fs/cgroup', fstype: 'cgroup2', superOptions: ['rw', 'nsdelegate'] }]);
    expect(parseMountinfo('')).toEqual([]);
  });

  it('resolves the cgroup of a host through its mount at /sys/fs/cgroup, the same files as without mountinfo', () => {
    const text = '0::/user.slice/app.slice/scope.scope\n';
    const expected = ['/sys/fs/cgroup/user.slice/app.slice/scope.scope/memory.max', '/sys/fs/cgroup/user.slice/app.slice/memory.max', '/sys/fs/cgroup/user.slice/memory.max', '/sys/fs/cgroup/memory.max'];
    expect(cgroupLimitPaths(text, HOST_V2_MOUNT)).toEqual(expected);
    expect(cgroupLimitPaths(text)).toEqual(expected);
  });

  it('finds the limit files of a container whose mount shows a sub-hierarchy, at the leaf the mount shows', () => {
    expect(cgroupLimitPaths('0::/docker/job/worker\n', REMAPPED_V2_MOUNT)).toEqual(['/sys/fs/cgroup/worker/memory.max', '/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('0::/docker/job\n', REMAPPED_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
  });

  it('takes a namespaced process at / as the root of its mount, whether the mount is at / or shows a clamped path', () => {
    expect(cgroupLimitPaths('0::/\n', HOST_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('0::/\n', DISTROBOX_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
  });

  it('takes a cgroup path outside the mount’s root as relative to the mount point, and never walks above the mount point', () => {
    expect(cgroupLimitPaths('0::/user.slice/scope.scope\n', REMAPPED_V2_MOUNT)).toEqual([
      '/sys/fs/cgroup/user.slice/scope.scope/memory.max',
      '/sys/fs/cgroup/user.slice/memory.max',
      '/sys/fs/cgroup/memory.max',
    ]);
    expect(cgroupLimitPaths('0::/docker/jobs/worker\n', REMAPPED_V2_MOUNT)).toEqual([
      '/sys/fs/cgroup/docker/jobs/worker/memory.max',
      '/sys/fs/cgroup/docker/jobs/memory.max',
      '/sys/fs/cgroup/docker/memory.max',
      '/sys/fs/cgroup/memory.max',
    ]);
  });

  it('finds the v1 memory limit files under a memory mount at a nonstandard point, and ignores the other v1 mounts', () => {
    expect(cgroupLimitPaths('4:cpu,cpuacct:/x\n4:memory:/x/y\n', `${V1_CPU_MOUNT}\n${V1_MEMORY_MOUNT}`)).toEqual([
      '/cgroups/mem/x/y/memory.limit_in_bytes',
      '/cgroups/mem/x/memory.limit_in_bytes',
      '/cgroups/mem/memory.limit_in_bytes',
    ]);
  });

  it('reads both limit files of a hybrid host, each under the mount that holds its controller', () => {
    const paths = cgroupLimitPaths('12:memory:/legacy/app\n0::/user.slice/scope.scope\n', HYBRID_MOUNTS);
    expect(paths).toEqual([
      '/sys/fs/cgroup/memory/legacy/app/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/legacy/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes',
      '/sys/fs/cgroup/unified/user.slice/scope.scope/memory.max',
      '/sys/fs/cgroup/unified/user.slice/memory.max',
      '/sys/fs/cgroup/unified/memory.max',
    ]);
    const files: Record<string, string> = { '/sys/fs/cgroup/memory/legacy/memory.limit_in_bytes': '2147483648\n', '/sys/fs/cgroup/unified/user.slice/memory.max': '4294967296\n' };
    expect(effectiveMemoryMb(16_384, paths.map((path) => files[path]))).toBe(2_048);
  });

  it('falls back to today’s fixed walk when mountinfo is empty, unreadable or holds no matching mount', () => {
    const text = '0::/user.slice/app.slice/scope.scope\n4:memory:/x\n';
    const today = ['/sys/fs/cgroup/user.slice/app.slice/scope.scope/memory.max', '/sys/fs/cgroup/user.slice/app.slice/memory.max', '/sys/fs/cgroup/user.slice/memory.max', '/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/x/memory.limit_in_bytes', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];
    expect(cgroupLimitPaths(text, '')).toEqual(today);
    expect(cgroupLimitPaths(text, 'garbage\n no mounts here\n')).toEqual(today);
    expect(cgroupLimitPaths(text, HOST_SD_MOUNT)).toEqual(today);
  });

  it('reads the mount that shadows an earlier one at its point, and never the copies under /run/host, in the distrobox sample', () => {
    expect(cgroupLimitPaths('0::/\n', DISTROBOX_OVERMOUNTS)).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('0::/user.slice/app.slice\n', DISTROBOX_OVERMOUNTS)).toEqual([
      '/sys/fs/cgroup/user.slice/app.slice/memory.max',
      '/sys/fs/cgroup/user.slice/memory.max',
      '/sys/fs/cgroup/memory.max',
    ]);
  });

  it('takes the mount that shadows another at its point, not the one it covers', () => {
    const covered = '60 40 0:50 /tenant /mnt/shared rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
    const shadow = '61 40 0:51 / /mnt/shared rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
    expect(cgroupLimitPaths('0::/tenant/job\n', `${covered}\n${shadow}`)).toEqual(['/mnt/shared/tenant/job/memory.max', '/mnt/shared/tenant/memory.max', '/mnt/shared/memory.max']);
  });

  it('drops a copy of the root cgroup under /run/host, or at any point outside /sys/fs/cgroup, when /sys/fs/cgroup has one of its type', () => {
    const copies = `${HOST_V2_MOUNT}\n${RUN_HOST_V2_MOUNT}\n${OTHER_V2_MOUNT}`;
    expect(cgroupLimitPaths('0::/user.slice\n', copies)).toEqual(['/sys/fs/cgroup/user.slice/memory.max', '/sys/fs/cgroup/memory.max']);
  });

  it('takes the sub-hierarchy mount that holds the process, whichever of two sibling mounts comes first', () => {
    const expected = ['/mnt/tenant/job/memory.max', '/mnt/tenant/memory.max'];
    expect(cgroupLimitPaths('0::/tenant/job\n', `${SIBLING_V2_MOUNT}\n${TENANT_V2_MOUNT}`)).toEqual(expected);
    expect(cgroupLimitPaths('0::/tenant/job\n', `${TENANT_V2_MOUNT}\n${SIBLING_V2_MOUNT}`)).toEqual(expected);
    expect(cgroupLimitPaths('0::/sibling/job\n', `${TENANT_V2_MOUNT}\n${SIBLING_V2_MOUNT}`)).toEqual(['/mnt/sibling/job/memory.max', '/mnt/sibling/memory.max']);
  });

  it('rejects a candidate whose ".." would leave the mount point, and reads no file outside it', () => {
    expect(cgroupLimitPaths('0::/../../etc\n', HOST_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('0::/../../etc\n', REMAPPED_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('0::/docker/job/../../../../etc/x\n', REMAPPED_V2_MOUNT)).toEqual(['/sys/fs/cgroup/memory.max']);
    expect(cgroupLimitPaths('4:memory:/../../etc\n', V1_MEMORY_MOUNT)).toEqual(['/cgroups/mem/memory.limit_in_bytes']);
  });
});

const HOST_V2_MOUNT = '57 55 0:32 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:10 - cgroup2 cgroup2 rw,seclabel,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting';
const DISTROBOX_V2_MOUNT = '1761 1759 0:32 /../../../../../.. /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:1661 master:10 - cgroup2 cgroup2 rw,seclabel,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting';
const REMAPPED_V2_MOUNT = '1761 1759 0:32 /docker/job /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
const HOST_SD_MOUNT = '40 63 179:1 / /run/media/pmigueld/SD\\040Archive rw,nosuid,nodev,noatime shared:1147 - ext4 /dev/mmcblk0p1 rw,lazytime,seclabel,errors=remount-ro';
const V1_CPU_MOUNT = '36 23 0:31 / /cgroups/cpu rw,nosuid,nodev,noexec,relatime - cgroup cgroup rw,cpu,cpuacct';
const V1_MEMORY_MOUNT = '35 23 0:31 / /cgroups/mem rw,nosuid,nodev,noexec,relatime shared:15 - cgroup cgroup rw,memory';
const HYBRID_MOUNTS = [
  '28 23 0:26 / /sys/fs/cgroup ro,nosuid,nodev,noexec shared:8 - tmpfs tmpfs ro,seclabel,size=4096k,nr_inodes=1024,mode=755,inode64',
  '29 28 0:27 / /sys/fs/cgroup/unified rw,nosuid,nodev,noexec,relatime shared:9 - cgroup2 cgroup2 rw,nsdelegate',
  '30 28 0:28 / /sys/fs/cgroup/memory rw,nosuid,nodev,noexec,relatime shared:10 - cgroup cgroup rw,memory',
].join('\n');
const DISTROBOX_OVERMOUNTS = [
  '1761 1759 0:32 /../../../../../.. /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:1661 master:10 - cgroup2 cgroup2 rw,seclabel,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting',
  '2152 2150 0:32 /../../../../../.. /run/host/sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:1691 master:10 - cgroup2 cgroup2 rw,seclabel,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting',
  '2438 1761 0:32 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime shared:1662 - cgroup2 cgroup2 rw,seclabel,nsdelegate,memory_recursiveprot,memory_hugetlb_accounting',
].join('\n');
const RUN_HOST_V2_MOUNT = '2152 2150 0:32 / /run/host/sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
const OTHER_V2_MOUNT = '70 57 0:60 / /mnt/other rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
const SIBLING_V2_MOUNT = '50 40 0:40 /sibling /mnt/sibling rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';
const TENANT_V2_MOUNT = '51 40 0:41 /tenant /mnt/tenant rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw,nsdelegate';

describe('the tests that get a DOM', () => {
  it('gives one to every interface test except those whose imports stay in the platform-neutral core', () => {
    const root = repository({
      'src/core/parse.ts': 'export const parse = 1;\n',
      'src/store/store.ts': "import '../core/parse.ts';\nexport const store = 1;\n",
      'src/test/helper.ts': "import '../store/store.ts';\n",
      'src/test/core.test.ts': "import '../core/parse.ts';\n",
      'src/test/store.test.ts': "import './helper.ts';\n",
      'src/test/view.test.tsx': "import '../core/parse.ts';\n",
      'server/test/api.test.ts': "import '../../src/store/store.ts';\n",
      'src/test/shebang.test.ts': "#!/usr/bin/env bun\nconst id = <T,>(value: T): T => value;\nimport '../core/parse.ts';\nexport { id };\n",
    });
    expect([...domTests(root, ['src/test/core.test.ts', 'src/test/store.test.ts', 'src/test/view.test.tsx', 'server/test/api.test.ts', 'src/test/shebang.test.ts'])].sort()).toEqual(['src/test/store.test.ts', 'src/test/view.test.tsx']);
  });
});
