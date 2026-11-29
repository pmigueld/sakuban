#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { affectedTests, discoverTests, openRun, workerCount, workersFor, workerShare } from './test-run.ts';

const ROOT = resolve(import.meta.dir, '..');
const TIMINGS = join(ROOT, 'node_modules', '.cache', 'sakuban-test-timings.json');
const FILE_DEADLINE_MS = Number(process.env.SAKUBAN_TEST_FILE_DEADLINE_MS ?? 600_000);

type Result = { file: string; code: number; ms: number; output: string; pass: number; fail: number; hung: boolean };

function readTimings(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(TIMINGS, 'utf8')) as Record<string, number>;
  } catch {
    return {};
  }
}

function writeTimings(timings: Record<string, number>): void {
  try {
    mkdirSync(dirname(TIMINGS), { recursive: true });
    writeFileSync(TIMINGS, JSON.stringify(timings));
  } catch {
    return;
  }
}

function count(output: string, word: 'pass' | 'fail'): number {
  return Number(new RegExp(`^\\s*(\\d+) ${word}$`, 'm').exec(output)?.[1] ?? 0);
}

const args = process.argv.slice(2);
const changed = args.find((arg) => arg === '--changed' || arg.startsWith('--changed='));
const bail = args.some((arg) => arg === '--bail' || arg.startsWith('--bail='));
const filters = args.filter((arg) => !arg.startsWith('-'));
const passed = args.filter((arg) => arg.startsWith('-') && arg !== changed && !arg.startsWith('--parallel'));

let files = discoverTests(ROOT).filter((file) => filters.length === 0 || filters.some((filter) => file.includes(filter.replace(/^\.\//, ''))));
if (changed !== undefined) files = affectedTests(ROOT, files, changed.includes('=') ? changed.slice(changed.indexOf('=') + 1) : 'HEAD');
if (files.length === 0) {
  console.log(changed !== undefined ? 'No test file is affected by the changes.' : 'No test files match.');
  process.exit(0);
}

const run = openRun();
const workers = Math.min(files.length, workersFor(workerCount(process.env.SAKUBAN_TEST_WORKERS, workerShare())));
const timings = readTimings();
const queue = [...files].sort((a, b) => (timings[b] ?? Number.MAX_SAFE_INTEGER) - (timings[a] ?? Number.MAX_SAFE_INTEGER));
const running = new Set<ReturnType<typeof Bun.spawn>>();
const results: Result[] = [];
let stopping = false;

function stop(signal: NodeJS.Signals): void {
  stopping = true;
  for (const child of running) child.kill(signal);
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

async function runFile(file: string): Promise<Result> {
  const started = performance.now();
  const child = Bun.spawn([process.execPath, 'test', '--no-orphans', ...passed, `./${file}`], {
    cwd: ROOT,
    env: { ...process.env, ...run.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  running.add(child);
  let hung = false;
  const deadline = setTimeout(() => {
    hung = true;
    child.kill('SIGKILL');
  }, FILE_DEADLINE_MS);
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const code = await child.exited;
  clearTimeout(deadline);
  running.delete(child);
  const output = `${stdout}${stderr}`;
  const ms = Math.round(performance.now() - started);
  return { file, code: hung ? 1 : code, ms, output, pass: count(output, 'pass'), fail: count(output, 'fail') + (hung ? 1 : 0), hung };
}

const wallStarted = performance.now();
async function worker(): Promise<void> {
  for (let file = queue.shift(); file !== undefined && !stopping; file = queue.shift()) {
    const result = await runFile(file);
    results.push(result);
    if (result.code !== 0 || result.output.includes('(fail)')) {
      process.stderr.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
      if (result.hung) process.stderr.write(`${file}: killed after ${FILE_DEADLINE_MS / 1000}s without finishing\n`);
      if (bail) stopping = true;
    } else {
      process.stderr.write(`${file}: ${result.pass} pass [${(result.ms / 1000).toFixed(1)}s]\n`);
    }
  }
}

await Promise.all(Array.from({ length: workers }, worker));
run.remove();

for (const result of results) if (!result.hung && result.code === 0) timings[result.file] = result.ms;
writeTimings(timings);

const failed = results.filter((result) => result.code !== 0);
const pass = results.reduce((sum, result) => sum + result.pass, 0);
const fail = results.reduce((sum, result) => sum + result.fail, 0);
const wall = ((performance.now() - wallStarted) / 1000).toFixed(1);
process.stderr.write(`\n${pass} pass, ${fail} fail, in ${results.length} of ${files.length} files on ${workers} workers [${wall}s]\n`);
if (failed.length > 0) process.stderr.write(`failed files:\n${failed.map((result) => `  ${relative(ROOT, join(ROOT, result.file))}`).join('\n')}\n`);
process.exit(failed.length > 0 || stopping || results.length < files.length ? 1 : 0);
