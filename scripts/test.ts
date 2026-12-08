#!/usr/bin/env bun
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, devNull, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_FILE_MB, DOM_BY_IMPORTS_ENV, isCommit, DOM_FILES_ENV, affectedTests, cgroupLimitPaths, diagnostics, discoverTests, domTests, effectiveMemoryMb, lastCount, memoryBudgetMb, nextAdmitted, openRun, parseTestArgs, runsAlive, selectTests, shareOf, withDefaultTimeout, workerCount, workersFor, workerShare } from './test-run.ts';

const ROOT = resolve(import.meta.dir, '..');
const TIMINGS = join(ROOT, 'node_modules', '.cache', 'sakuban-test-records.json');
const FILE_DEADLINE_MS = Number(process.env.SAKUBAN_TEST_FILE_DEADLINE_MS ?? 120_000);
const KILL_GRACE_MS = 2_000;
const DRAIN_AFTER_EXIT_MS = 2_000;

function readLimit(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

const totalMb = Math.floor(totalmem() / 1048576);
const machineMb = process.platform === 'linux' ? effectiveMemoryMb(totalMb, cgroupLimitPaths(readLimit('/proc/self/cgroup') ?? '').map(readLimit)) : totalMb;

type Result = { file: string; code: number; ms: number; mb: number; cpuMs: number; stdout: string; stderr: string; output: string; pass: number; fail: number; hung: boolean };
type FileRecord = { ms: number; mb: number };

function readRecords(): { [file: string]: FileRecord } {
  try {
    return JSON.parse(readFileSync(TIMINGS, 'utf8')) as { [file: string]: FileRecord };
  } catch {
    return {};
  }
}

function saveRecords(measured: { [file: string]: FileRecord }): void {
  const partial = `${TIMINGS}.${process.pid}`;
  try {
    mkdirSync(dirname(TIMINGS), { recursive: true });
    writeFileSync(partial, JSON.stringify({ ...readRecords(), ...measured }));
    renameSync(partial, TIMINGS);
  } catch {
    return;
  }
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    return;
  }
}

async function collect(stream: ReadableStream<Uint8Array>, exited: Promise<unknown>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let drained = false;
  void exited.then(() => setTimeout(() => !drained && void reader.cancel(), DRAIN_AFTER_EXIT_MS).unref());
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  drained = true;
  return text + decoder.decode();
}

const parsed = parseTestArgs(process.argv.slice(2), (token) => isCommit(ROOT, token));
const { filters, changed, bail, watch } = parsed;
const passed = withDefaultTimeout(parsed.passed);
let files = selectTests(ROOT, discoverTests(ROOT), filters);
if (files.length === 0) {
  console.error(`No test file matches ${filters.join(' ')}.`);
  process.exit(1);
}
const dom = domTests(ROOT, files);
if (changed !== undefined) files = affectedTests(ROOT, files, changed, (test) => dom.has(test));
if (files.length === 0) {
  console.log('No test file is affected by the changes.');
  process.exit(0);
}

const run = openRun();
const env = { ...process.env, ...run.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', [DOM_FILES_ENV]: [...dom].join('\n') };

if (watch) {
  workerShare();
  const child = Bun.spawn([process.execPath, 'test', '--watch', '--isolate', ...passed, ...files.map((file) => `./${file}`)], { cwd: ROOT, env: { ...env, [DOM_BY_IMPORTS_ENV]: '1' }, stdio: ['inherit', 'inherit', 'inherit'], detached: true });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      killGroup(child.pid, signal);
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), KILL_GRACE_MS).unref();
    });
  }
  const code = await child.exited;
  killGroup(child.pid, 'SIGKILL');
  run.remove();
  process.exit(code);
}

const SHARE_REFRESH_MS = 2_000;
const cores = Math.max(1, availableParallelism() - 1);
workerShare();
let share = { slots: 1, budgetMb: 0, at: Number.NEGATIVE_INFINITY };

function currentShare(): { slots: number; budgetMb: number } {
  const now = performance.now();
  if (now - share.at < SHARE_REFRESH_MS) return share;
  const runs = runsAlive();
  share = {
    slots: Math.min(files.length, workersFor(workerCount(process.env.SAKUBAN_TEST_WORKERS, shareOf(cores, runs)))),
    budgetMb: memoryBudgetMb(process.env.SAKUBAN_TEST_MEMORY_MB, machineMb, runs),
    at: now,
  };
  return share;
}
let mostAtOnce = 0;
const known = readRecords();
const expectedMb = (file: string) => known[file]?.mb ?? DEFAULT_FILE_MB;
const queue = [...files].sort((a, b) => (known[b]?.ms ?? Number.MAX_SAFE_INTEGER) - (known[a]?.ms ?? Number.MAX_SAFE_INTEGER));
const running = new Set<number>();
const inFlight = new Map<string, number>();
const results: Result[] = [];
let stopping = false;

function stop(signal: NodeJS.Signals): void {
  stopping = true;
  for (const pid of running) killGroup(pid, signal);
  setTimeout(() => {
    for (const pid of running) killGroup(pid, 'SIGKILL');
  }, KILL_GRACE_MS).unref();
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

async function runFile(file: string): Promise<Result> {
  const started = performance.now();
  const child = Bun.spawn([process.execPath, 'test', ...passed, `./${file}`], { cwd: ROOT, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true });
  running.add(child.pid);
  let hung = false;
  const deadline = setTimeout(() => {
    hung = true;
    killGroup(child.pid, 'SIGTERM');
    setTimeout(() => killGroup(child.pid, 'SIGKILL'), KILL_GRACE_MS).unref();
  }, FILE_DEADLINE_MS);
  const [stdout, stderr, code] = await Promise.all([collect(child.stdout, child.exited), collect(child.stderr, child.exited), child.exited]);
  clearTimeout(deadline);
  killGroup(child.pid, 'SIGKILL');
  running.delete(child.pid);
  const usage = child.resourceUsage();
  const output = `${stdout}${stderr}`;
  return {
    file,
    code: hung ? 1 : code,
    ms: Math.round(performance.now() - started),
    mb: Math.round((usage?.maxRSS ?? 0) / 1048576),
    cpuMs: Number((usage?.cpuTime.total ?? 0n) / 1000n),
    stdout,
    stderr,
    output,
    pass: lastCount(stderr, 'pass'),
    fail: hung ? Math.max(1, lastCount(stderr, 'fail')) : Math.max(lastCount(stderr, 'fail'), code === 0 ? 0 : 1),
    hung,
  };
}

function report(result: Result): void {
  results.push(result);
  if (result.code !== 0) {
    process.stderr.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
    if (result.hung) process.stderr.write(`${result.file}: stopped after ${FILE_DEADLINE_MS / 1000}s without finishing\n`);
    if (bail !== undefined && results.reduce((sum, each) => sum + each.fail, 0) >= bail) stopping = true;
    return;
  }
  const said = [result.stdout.replace(/^bun test v\d[^\n]*\n/, '').trimEnd(), diagnostics(result.stderr, result.file).trim()].filter(Boolean).join('\n');
  process.stderr.write(`${result.file}: ${result.pass} pass [${(result.ms / 1000).toFixed(1)}s, ${result.mb} MB]\n${said === '' ? '' : `${said}\n`}`);
}

const wallStarted = performance.now();
await new Promise<void>((finished) => {
  const pump = () => {
    for (;;) {
      if (stopping) queue.length = 0;
      const { slots, budgetMb } = currentShare();
      const index = nextAdmitted(queue, [...inFlight.values()], slots, budgetMb, expectedMb);
      if (index === -1) break;
      const [file] = queue.splice(index, 1);
      inFlight.set(file, expectedMb(file));
      mostAtOnce = Math.max(mostAtOnce, inFlight.size);
      void runFile(file).then((result) => {
        inFlight.delete(file);
        report(result);
        pump();
      });
    }
    if (queue.length === 0 && inFlight.size === 0) finished();
  };
  pump();
});
run.remove();
saveRecords(Object.fromEntries(results.filter((result) => result.code === 0).map((result) => [result.file, { ms: result.ms, mb: result.mb }])));

const failed = results.filter((result) => result.code !== 0);
const pass = results.reduce((sum, result) => sum + result.pass, 0);
const fail = results.reduce((sum, result) => sum + result.fail, 0);
const cpu = (results.reduce((sum, result) => sum + result.cpuMs, 0) / 1000).toFixed(1);
const wall = ((performance.now() - wallStarted) / 1000).toFixed(1);
const largest = [...results].sort((a, b) => b.mb - a.mb).slice(0, 3).map((result) => `${result.file} ${result.mb} MB`).join(', ');
process.stderr.write(`\n${pass} pass, ${fail} fail, in ${results.length} of ${files.length} files, at most ${mostAtOnce} at once within ${currentShare().budgetMb} MB [${wall}s, ${cpu}s CPU]\nlargest: ${largest}\n`);
if (failed.length > 0) process.stderr.write(`failed files:\n${failed.map((result) => `  ${result.file}`).join('\n')}\n`);
process.exit(failed.length > 0 || results.length < files.length ? 1 : 0);
