#!/usr/bin/env bun
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { affectedTests, diagnostics, discoverTests, getsDom, lastCount, openRun, parseTestArgs, selectTests, workerCount, workersFor, workerShare } from './test-run.ts';

const ROOT = resolve(import.meta.dir, '..');
const TIMINGS = join(ROOT, 'node_modules', '.cache', 'sakuban-test-timings.json');
const FILE_DEADLINE_MS = Number(process.env.SAKUBAN_TEST_FILE_DEADLINE_MS ?? 600_000);
const KILL_GRACE_MS = 2_000;
const DRAIN_AFTER_EXIT_MS = 2_000;

type Result = { file: string; code: number; ms: number; output: string; pass: number; fail: number; hung: boolean };

function readTimings(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(TIMINGS, 'utf8')) as Record<string, number>;
  } catch {
    return {};
  }
}

function saveTimings(measured: Record<string, number>): void {
  const partial = `${TIMINGS}.${process.pid}`;
  try {
    mkdirSync(dirname(TIMINGS), { recursive: true });
    writeFileSync(partial, JSON.stringify({ ...readTimings(), ...measured }));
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

const { filters, passed, changed, bail, watch } = parseTestArgs(process.argv.slice(2));
let files = selectTests(ROOT, discoverTests(ROOT), filters);
if (changed !== undefined) files = affectedTests(ROOT, files, changed, getsDom);
if (files.length === 0) {
  console.log(changed !== undefined ? 'No test file is affected by the changes.' : 'No test files match.');
  process.exit(0);
}

const run = openRun();
const env = { ...process.env, ...run.env };

if (watch) {
  const child = Bun.spawn([process.execPath, 'test', '--watch', '--isolate', ...passed, ...files.map((file) => `./${file}`)], { cwd: ROOT, env, stdio: ['inherit', 'inherit', 'inherit'] });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
  const code = await child.exited;
  run.remove();
  process.exit(code);
}

const workers = Math.min(files.length, workersFor(workerCount(process.env.SAKUBAN_TEST_WORKERS, workerShare())));
const known = readTimings();
const queue = [...files].sort((a, b) => (known[b] ?? Number.MAX_SAFE_INTEGER) - (known[a] ?? Number.MAX_SAFE_INTEGER));
const running = new Set<number>();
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
  const output = `${stdout}${stderr}`;
  return { file, code: hung ? 1 : code, ms: Math.round(performance.now() - started), output, pass: lastCount(output, 'pass'), fail: lastCount(output, 'fail') + (hung ? 1 : 0), hung };
}

const wallStarted = performance.now();
async function worker(): Promise<void> {
  for (let file = queue.shift(); file !== undefined && !stopping; file = queue.shift()) {
    const result = await runFile(file);
    results.push(result);
    if (result.code !== 0) {
      process.stderr.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
      if (result.hung) process.stderr.write(`${file}: stopped after ${FILE_DEADLINE_MS / 1000}s without finishing\n`);
      if (bail) stopping = true;
    } else {
      const said = diagnostics(result.output).trim();
      process.stderr.write(`${file}: ${result.pass} pass [${(result.ms / 1000).toFixed(1)}s]\n${said === '' ? '' : `${said}\n`}`);
    }
  }
}

await Promise.all(Array.from({ length: workers }, worker));
run.remove();
saveTimings(Object.fromEntries(results.filter((result) => result.code === 0).map((result) => [result.file, result.ms])));

const failed = results.filter((result) => result.code !== 0);
const pass = results.reduce((sum, result) => sum + result.pass, 0);
const fail = results.reduce((sum, result) => sum + result.fail, 0);
const wall = ((performance.now() - wallStarted) / 1000).toFixed(1);
process.stderr.write(`\n${pass} pass, ${fail} fail, in ${results.length} of ${files.length} files on ${workers} workers [${wall}s]\n`);
if (failed.length > 0) process.stderr.write(`failed files:\n${failed.map((result) => `  ${result.file}`).join('\n')}\n`);
process.exit(failed.length > 0 || results.length < files.length ? 1 : 0);
