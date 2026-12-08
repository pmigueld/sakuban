import { run } from 'mitata';
import { openRun } from '../scripts/test-run.ts';

const CHILD_ENV = 'SAKUBAN_BENCH_RUN';
const KILL_GRACE_MS = 2_000;

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    return;
  }
}

if (process.env[CHILD_ENV] === undefined) {
  const [requested = 'all', ...rest] = process.argv.slice(2);
  const own = openRun();
  let current: number | undefined;
  let cancelled = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      cancelled = true;
      if (current === undefined) return;
      const pid = current;
      killGroup(pid, signal);
      setTimeout(() => killGroup(pid, 'SIGKILL'), KILL_GRACE_MS).unref();
    });
  }
  let code = 0;
  for (const part of requested === 'all' ? ['server', 'ui'] : [requested]) {
    if (cancelled) break;
    const child = Bun.spawn([process.execPath, import.meta.path, part, ...rest], { env: { ...process.env, ...own.env, [CHILD_ENV]: own.root }, stdio: ['inherit', 'inherit', 'inherit'], detached: true });
    current = child.pid;
    code = await child.exited;
    killGroup(child.pid, 'SIGKILL');
    current = undefined;
    if (code !== 0 || cancelled) break;
  }
  own.remove();
  process.exit(cancelled ? 130 : code);
}

const [scope = 'all', pattern] = process.argv.slice(2);
if (!['all', 'server', 'ui'].includes(scope)) throw new Error(`unknown scope ${scope}: use server, ui or all`);

if (scope === 'all' || scope === 'server') {
  const { registerServerBenchmarks } = await import('./server/server.bench.ts');
  registerServerBenchmarks();
}
if (scope === 'all' || scope === 'ui') {
  process.env.SAKUBAN_BENCH_SIZES ??= 'own,20x50';
  const { registerUiBenchmarks } = await import('./ui/register.ts');
  await registerUiBenchmarks();
}

await run({ filter: pattern === undefined ? undefined : new RegExp(pattern) });

if (scope === 'all' || scope === 'ui') {
  const { uiSampleSummary } = await import('./ui/register.ts');
  console.log(`\nlast sample of each UI benchmark (render time, components re-rendered, commits)\n${await uiSampleSummary()}`);
}
