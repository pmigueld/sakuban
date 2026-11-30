import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';

const RUNS = 'sakuban-test-share';
const RUN_PREFIX = 'skt-';
const OLDER_RUN_PREFIXES = ['skr-', 'sakuban-run-'];
const START_FILE = '.start';
const UNKNOWN = 'unknown';
const AGENT_PROGRAMS = new Set(['claude', 'codex', 'opencode', 'pi', 'sbx']);
const START = /^([0-9a-f]{10}|unknown)$/;

export type Alive = (pid: number) => boolean;
export type Identity = (pid: number) => string | null;

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function startOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return started === '' ? null : createHash('sha256').update(started).digest('hex').slice(0, 10);
  } catch {
    return null;
  }
}

export function sameRun(pid: number, recorded: string | null, isAlive: Alive, identity: Identity): boolean {
  if (!isAlive(pid)) return false;
  if (recorded === null || recorded === UNKNOWN) return true;
  const now = identity(pid);
  return now === null || now === recorded;
}

function parseEntry(name: string): { pid: number; start: string } | null {
  const match = /^(\d+)-([0-9a-f]{10}|unknown)$/.exec(name);
  return match ? { pid: Number(match[1]), start: match[2] } : null;
}

export function liveRuns(registry: string, isAlive: Alive = alive, identity: Identity = startOf): string[] {
  const live: string[] = [];
  for (const name of readdirSync(registry)) {
    const entry = parseEntry(name);
    if (entry && sameRun(entry.pid, entry.start, isAlive, identity)) live.push(name);
    else rmSync(join(registry, name), { force: true });
  }
  return live;
}

export function shareOf(budget: number, runs: number): number {
  return Math.max(1, Math.floor(budget / Math.max(1, runs)));
}

export function workerCount(raw: string | undefined, share: number): number | string {
  const value = raw?.trim() ?? '';
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  if (/^[1-9]\d*%$/.test(value)) return value;
  return share;
}

export function workersFor(count: number | string, cores = availableParallelism()): number {
  if (typeof count === 'number') return count;
  return Math.max(1, Math.floor((cores * Number.parseInt(count, 10)) / 100));
}

export function workerShare(base = tmpdir(), cores = availableParallelism(), pid = process.pid, isAlive: Alive = alive, identity: Identity = startOf): number {
  const registry = join(base, RUNS);
  mkdirSync(registry, { recursive: true });
  const mine = join(registry, `${pid}-${identity(pid) ?? UNKNOWN}`);
  writeFileSync(mine, '');
  process.on('exit', () => rmSync(mine, { force: true }));
  return shareOf(Math.max(1, cores - 1), liveRuns(registry, isAlive, identity).length);
}

export function recordedStart(folder: string): string | null {
  try {
    const text = readFileSync(join(folder, START_FILE), 'utf8').trim();
    return START.test(text) ? text : null;
  } catch {
    return null;
  }
}

export function recordStart(folder: string, start: string): void {
  const partial = join(folder, `${START_FILE}.${process.pid}`);
  writeFileSync(partial, start);
  renameSync(partial, join(folder, START_FILE));
}

export function sweepStaleRuns(base: string, isAlive: Alive = alive, identity: Identity = startOf): string[] {
  const swept: string[] = [];
  for (const name of readdirSync(base)) {
    const prefix = [RUN_PREFIX, ...OLDER_RUN_PREFIXES].find((known) => name.startsWith(known));
    if (prefix === undefined) continue;
    const pid = Number(name.slice(prefix.length).split('-')[0]);
    const folder = join(base, name);
    if (sameRun(pid, prefix === RUN_PREFIX ? recordedStart(folder) : null, isAlive, identity)) continue;
    rmSync(folder, { recursive: true, force: true });
    swept.push(name);
  }
  return swept;
}

export function pathWithoutAgents(path: string, mirrors: string): string {
  return path
    .split(delimiter)
    .filter((dir) => isAbsolute(dir))
    .map((dir, index) => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return dir;
      }
      if (!entries.some((name) => AGENT_PROGRAMS.has(name.toLowerCase()))) return dir;
      const mirror = join(mirrors, String(index));
      mkdirSync(mirror, { recursive: true });
      for (const name of entries) {
        if (!AGENT_PROGRAMS.has(name.toLowerCase())) symlinkSync(join(dir, name), join(mirror, name));
      }
      return mirror;
    })
    .join(delimiter);
}

export const ROOT_ENV = 'SAKUBAN_TEST_ROOT';

export type TestRun = { root: string; env: Record<string, string>; remove(): void };

export function openRun(base = tmpdir(), pid = process.pid, path = process.env.PATH ?? '', identity: Identity = startOf): TestRun {
  sweepStaleRuns(base, alive, identity);
  const root = mkdtempSync(join(base, `${RUN_PREFIX}${pid}-`));
  recordStart(root, identity(pid) ?? UNKNOWN);
  const env = { PATH: pathWithoutAgents(path, join(root, 'path')), TMPDIR: root, TMP: root, TEMP: root, [ROOT_ENV]: root };
  return { root, env, remove: () => rmSync(root, { recursive: true, force: true }) };
}

const TEST_FILE = /(^|\/)[^/]+[._](test|spec)\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/;
const NOT_TESTED = /^(node_modules|dist|src-tauri)\//;

function gitFiles(root: string, [command, ...args]: string[]): string[] {
  return execFileSync('git', [command, '-z', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
}

export function discoverTests(root: string): string[] {
  return [...new Set(gitFiles(root, ['ls-files', '--cached', '--others', '--exclude-standard']))]
    .filter((file) => TEST_FILE.test(file) && !NOT_TESTED.test(file) && existsSync(join(root, file)))
    .sort();
}

export function selectTests(root: string, tests: string[], filters: string[]): string[] {
  if (filters.length === 0) return tests;
  const selected = new Set<string>();
  for (const filter of filters) {
    const exact = relative(root, resolve(root, filter));
    const part = isAbsolute(filter) ? exact : filter.replace(/^\.\//, '');
    if (tests.includes(exact)) selected.add(exact);
    else for (const test of tests) if (test.includes(part)) selected.add(test);
  }
  return tests.filter((test) => selected.has(test));
}

export const EVERY_TEST = ['bunfig.toml', 'package.json', 'bun.lock', 'tsconfig.json', 'tsconfig.test.json', 'tsconfig.server.json', 'scripts/test.ts', 'scripts/test-run.ts', 'scripts/test-preload.ts'];
export const EVERY_DOM_TEST = ['src/test/setup.ts'];

export function changedFiles(root: string, ref: string): Set<string> {
  return new Set([...gitFiles(root, ['diff', '--name-only', ref, '--']), ...gitFiles(root, ['ls-files', '--others', '--exclude-standard'])]);
}

const LOADERS: { [extension: string]: 'ts' | 'tsx' | 'js' | 'jsx' } = { '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx' };
const transpilers = new Map<string, InstanceType<typeof Bun.Transpiler>>();

const MISSING_IMPORT_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx', '/index.ts', '/index.tsx', '/index.js'];

export function importsOf(root: string, file: string): string[] {
  const loader = LOADERS[extname(file)];
  if (loader === undefined || !existsSync(join(root, file))) return [];
  if (!transpilers.has(loader)) transpilers.set(loader, new Bun.Transpiler({ loader }));
  const source = readFileSync(join(root, file), 'utf8').replace(/^#![^\n]*/, '');
  const found: string[] = [];
  const templated = [...source.matchAll(/\bimport\(\s*`([^`$]+)(\$\{)?/g)].flatMap((match) => {
    if (match[2] === undefined || !match[1].endsWith('/')) return [{ path: match[1] }];
    try {
      const folder = match[1].startsWith('@/') ? join(root, match[1].slice(2)) : join(root, dirname(file), match[1]);
      return readdirSync(folder).map((name) => ({ path: `${match[1]}${name}` }));
    } catch {
      return [{ path: match[1] }];
    }
  });
  for (const scanned of [...transpilers.get(loader)!.scanImports(source), ...templated]) {
    const path = scanned.path.replace(/[?#].*$/, '');
    if (!path.startsWith('.') && !path.startsWith('@/')) continue;
    const wanted = path.startsWith('@/') ? join(root, path.slice(2)) : path;
    try {
      const target = relative(root, Bun.resolveSync(wanted, join(root, dirname(file))));
      if (!target.startsWith('..') && !target.includes('node_modules/')) found.push(target);
    } catch {
      const missing = relative(root, resolve(join(root, dirname(file)), wanted));
      if (!missing.startsWith('..')) for (const suffix of MISSING_IMPORT_SUFFIXES) found.push(`${missing}${suffix}`);
    }
  }
  return found;
}

export function affectedTests(given: string, tests: string[], ref: string, getsDom: (test: string) => boolean = () => false): string[] {
  const root = realpathSync(given);
  const changed = changedFiles(root, ref);
  if (EVERY_TEST.some((file) => changed.has(file))) return tests;
  const domChanged = EVERY_DOM_TEST.some((file) => changed.has(file));
  const importers = new Map<string, Set<string>>();
  const seen = new Set<string>(tests);
  const forward = [...tests];
  for (let file = forward.shift(); file !== undefined; file = forward.shift()) {
    for (const target of importsOf(root, file)) {
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target)!.add(file);
      if (!seen.has(target)) {
        seen.add(target);
        forward.push(target);
      }
    }
  }
  const reached = new Set<string>();
  const outward = [...changed];
  for (let file = outward.shift(); file !== undefined; file = outward.shift()) {
    if (reached.has(file)) continue;
    reached.add(file);
    for (const importer of importers.get(file) ?? []) outward.push(importer);
  }
  return tests.filter((test) => reached.has(test) || (domChanged && getsDom(test)));
}

const WITHOUT_DOM = new Set([
  'src/test/core/workspace.test.ts',
  'src/test/invariants/history-turns.test.ts',
  'src/test/invariants/machines-bring-out.test.ts',
  'src/test/invariants/machines-column-align.test.ts',
  'src/test/invariants/machines-contents-move.test.ts',
  'src/test/invariants/machines-document-reveal.test.ts',
  'src/test/invariants/machines-edit-session.test.ts',
  'src/test/invariants/machines-gesture.test.ts',
  'src/test/invariants/machines-resource.test.ts',
  'src/test/invariants/machines-run-launch.test.ts',
  'src/test/invariants/machines-session.test.ts',
  'src/test/regressions/bugs-theme-build.property.test.ts',
]);

const PLATFORM_NEUTRAL = ['src/core/', 'src/test/'];
export const DOM_FILES_ENV = 'SAKUBAN_TEST_DOM_FILES';
export const DOM_BY_IMPORTS_ENV = 'SAKUBAN_TEST_DOM_BY_IMPORTS';

export function domTests(given: string, tests: string[]): Set<string> {
  const root = realpathSync(given);
  const imports = new Map<string, string[]>();
  const importsOfCached = (file: string) => {
    if (!imports.has(file)) imports.set(file, importsOf(root, file));
    return imports.get(file)!;
  };
  const needsDom = (test: string): boolean => {
    if (!test.startsWith('src/test/') || WITHOUT_DOM.has(test)) return false;
    if (test.endsWith('.tsx')) return true;
    const seen = new Set([test]);
    const queue = [test];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (!PLATFORM_NEUTRAL.some((folder) => file!.startsWith(folder))) return true;
      for (const target of importsOfCached(file)) if (!seen.has(target)) seen.add(target), queue.push(target);
    }
    return false;
  };
  return new Set(tests.filter(needsDom));
}

const VALUE_FLAGS = new Set(['-t', '--test-name-pattern', '--timeout', '--rerun-each', '--retry', '--seed', '--reporter', '--reporter-outfile', '--coverage-reporter', '--coverage-dir', '--max-concurrency', '--preload', '--define', '-d']);
const BUN_REPORT = /^(bun test v\d.*|\((pass|skip|todo)\) .* \[\d+(\.\d+)?m?s\]|\s+\d+ (pass|fail|skip|todo|error|errors|snapshots?|expect\(\) calls)|Ran \d+ tests? across \d+ files?\. \[.*\]|\s*)$/;

export type TestArgs = { filters: string[]; passed: string[]; changed: string | undefined; bail: number | undefined; watch: boolean };

export function parseTestArgs(args: string[], isRef: (token: string) => boolean = () => false): TestArgs {
  const filters: string[] = [];
  const passed: string[] = [];
  let changed: string | undefined;
  let bail: number | undefined;
  let watch = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') continue;
    if (arg === '--changed' && args[index + 1] !== undefined && !args[index + 1].startsWith('-') && isRef(args[index + 1])) changed = args[++index];
    else if (arg === '--changed' || arg.startsWith('--changed=')) changed = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : 'HEAD';
    else if (arg === '--watch') watch = true;
    else if (arg.startsWith('--parallel') || arg === '--isolate' || arg === '--no-isolate') continue;
    else if (VALUE_FLAGS.has(arg)) passed.push(arg, args[++index] ?? '');
    else if (arg.startsWith('-')) {
      if (arg === '--bail' && /^[1-9]\d*$/.test(args[index + 1] ?? '')) {
        bail = Number(args[++index]);
        passed.push(`--bail=${bail}`);
      } else {
        if (arg === '--bail') bail = 1;
        else if (arg.startsWith('--bail=')) bail = Math.max(1, Number.parseInt(arg.slice('--bail='.length), 10) || 1);
        passed.push(arg);
      }
    } else filters.push(arg);
  }
  return { filters, passed, changed, bail, watch };
}

export function lastCount(output: string, word: 'pass' | 'fail'): number {
  const bailed = word === 'fail' ? [...output.matchAll(/^Bailed out after (\d+) failures?/gm)].at(-1)?.[1] : undefined;
  if (bailed !== undefined) return Number(bailed);
  const total = [...output.matchAll(new RegExp(`^\\s*(\\d+) ${word}$`, 'gm'))].at(-1)?.[1];
  return total === undefined ? 0 : Number(total);
}

export function diagnostics(stderr: string, file: string): string {
  const header = new Set([`${file}:`, `./${file}:`]);
  return stderr
    .split('\n')
    .filter((line) => !header.has(line) && !BUN_REPORT.test(line))
    .join('\n');
}

export const DEFAULT_FILE_MB = 300;
const MEMORY_SHARE = 0.4;

export function runsAlive(base = tmpdir(), isAlive: Alive = alive, identity: Identity = startOf): number {
  return Math.max(1, liveRuns(join(base, RUNS), isAlive, identity).length);
}

export function memoryBudgetMb(raw: string | undefined, totalMb: number, runs: number): number {
  const value = raw?.trim() ?? '';
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  return Math.max(DEFAULT_FILE_MB, Math.floor((totalMb * MEMORY_SHARE) / Math.max(1, runs)));
}

export function effectiveMemoryMb(totalMb: number, limits: (string | null | undefined)[]): number {
  const capped = limits.map((text) => {
    const value = text?.trim() ?? '';
    return /^[1-9]\d*$/.test(value) ? Math.floor(Number(value) / 1048576) : Infinity;
  });
  return Math.min(totalMb, ...capped);
}

const CGROUP_ROOT = '/sys/fs/cgroup';
const CGROUP_FALLBACK = [join(CGROUP_ROOT, 'memory.max'), join(CGROUP_ROOT, 'memory', 'memory.limit_in_bytes')];

export type Mount = { root: string; point: string; fstype: string; superOptions: string[] };

function unescapeMount(text: string): string {
  return text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
}

export function parseMountinfo(text: string): Mount[] {
  const mounts: Mount[] = [];
  for (const line of text.split('\n')) {
    const fields = line.trim().split(' ');
    const separator = fields.indexOf('-', 6);
    if (separator === -1 || fields.length < separator + 3) continue;
    mounts.push({
      root: unescapeMount(fields[3]),
      point: unescapeMount(fields[4]),
      fstype: fields[separator + 1],
      superOptions: (fields[separator + 3] ?? '').split(','),
    });
  }
  return mounts;
}

function segments(path: string): string[] {
  return path.split('/').filter((part) => part !== '');
}

function isUnder(point: string, dir: string): boolean {
  return point === dir || point.startsWith(`${dir}/`);
}

function visibleMounts(mounts: Mount[]): Mount[] {
  const latest = mounts.filter((mount, index) => !mounts.slice(index + 1).some((later) => later.point === mount.point));
  const atRoot = latest.filter((mount) => mount.point === CGROUP_ROOT);
  return latest.filter((mount) => {
    if (isUnder(mount.point, '/run/host')) return false;
    return isUnder(mount.point, CGROUP_ROOT) || !atRoot.some((home) => home.fstype === mount.fstype);
  });
}

function confined(parts: string[]): string[] | undefined {
  const kept: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part !== '..') kept.push(part);
    else if (kept.length === 0) return undefined;
    else kept.pop();
  }
  return kept;
}

function walkUp(base: string, parts: string[], file: string): string[] {
  const files: string[] = [];
  for (let depth = parts.length; depth >= 0; depth -= 1) {
    const inside = confined(parts.slice(0, depth));
    if (inside !== undefined) files.push(join(base, ...inside, file));
  }
  return [...new Set(files)];
}

function locate(mounts: Mount[], cgroup: string, canonical: string): { base: string; parts: string[] } {
  const parts = segments(cgroup);
  let found: Mount | undefined;
  let depth = -1;
  for (const mount of mounts) {
    const root = segments(mount.root);
    const prefix = root.length <= parts.length && root.every((part, index) => part === parts[index]);
    if (prefix && root.length >= depth) {
      found = mount;
      depth = root.length;
    }
  }
  if (found === undefined) return { base: canonical, parts };
  return { base: found.point, parts: parts.slice(depth) };
}

export function cgroupLimitPaths(text: string, mountinfo = ''): string[] {
  const mounts = visibleMounts(parseMountinfo(mountinfo));
  const unified = mounts.filter((mount) => mount.fstype === 'cgroup2');
  const memory = mounts.filter((mount) => mount.fstype === 'cgroup' && mount.superOptions.includes('memory'));
  const files: string[] = [];
  for (const line of text.split('\n')) {
    const match = /^\d+:([^:]*):(.*)$/.exec(line.trim());
    if (match === null) continue;
    const [, controllers, cgroup] = match;
    if (controllers === '') {
      const { base, parts } = locate(unified, cgroup, CGROUP_ROOT);
      files.push(...walkUp(base, parts, 'memory.max'));
    } else if (controllers.split(',').includes('memory')) {
      const { base, parts } = locate(memory, cgroup, join(CGROUP_ROOT, 'memory'));
      files.push(...walkUp(base, parts, 'memory.limit_in_bytes'));
    }
  }
  return files.length > 0 ? files : CGROUP_FALLBACK;
}

export function nextAdmitted(queue: string[], inFlightMb: number[], slots: number, budgetMb: number, expectedMb: (file: string) => number): number {
  if (queue.length === 0 || inFlightMb.length >= slots) return -1;
  if (inFlightMb.length === 0) return 0;
  const used = inFlightMb.reduce((sum, mb) => sum + mb, 0);
  return queue.findIndex((file) => used + expectedMb(file) <= budgetMb);
}

export const DEFAULT_TEST_TIMEOUT_MS = 30_000;

export function withDefaultTimeout(passed: string[]): string[] {
  return passed.some((arg) => arg === '--timeout' || arg.startsWith('--timeout=')) ? passed : [...passed, `--timeout=${DEFAULT_TEST_TIMEOUT_MS}`];
}

export function isCommit(root: string, token: string): boolean {
  if (existsSync(resolve(root, token))) return false;
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${token}^{commit}`], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
