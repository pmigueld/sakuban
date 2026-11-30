import { run } from 'mitata';
import { openRun } from '../scripts/test-run.ts';

const CHILD_ENV = 'SAKUBAN_BENCH_RUN';

if (process.env[CHILD_ENV] === undefined) {
  const own = openRun();
  const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], { env: { ...process.env, ...own.env, [CHILD_ENV]: own.root }, stdio: ['inherit', 'inherit', 'inherit'] });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
  const code = await child.exited;
  own.remove();
  process.exit(code);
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
