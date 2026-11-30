#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = resolve(import.meta.dir, '..');
const modelsDir = resolve(process.argv[2] ?? join(here, 'verify', 'tla'));
const checker = process.env.SAKUBAN_TLA_CHECKER ?? 'tla-mc';

const files = readdirSync(modelsDir).sort();
const models = files.filter((name) => name.endsWith('.tla'));
const configs = files.filter((name) => name.endsWith('.cfg'));

if (models.length === 0) {
  console.error(`no TLA+ models under ${modelsDir}`);
  process.exit(1);
}

let failed = 0;
let checks = 0;
for (const file of models) {
  const name = file.slice(0, -'.tla'.length);
  const matching = configs.filter((config) => config.startsWith(name));
  if (matching.length === 0) {
    console.error(`${name}: no ${name}.cfg beside it`);
    failed += 1;
    continue;
  }
  for (const configName of matching) {
    checks += 1;
    const meta = mkdtempSync(join(tmpdir(), 'sakuban-tla-'));
    const started = Date.now();
    const run = spawnSync(checker, ['-workers', '2', '-metadir', meta, '-config', join(modelsDir, configName), file], {
      cwd: modelsDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    rmSync(meta, { recursive: true, force: true });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (run.error) {
      const code = (run.error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        console.error(`${checker} was not found on PATH.`);
        if (checker === 'tla-mc') console.error('Install it with: cargo install tla-mc --locked --version 0.3.0');
        process.exit(1);
      }
      failed += 1;
      console.error(`${name} with ${configName}: FAILED in ${seconds}s (the checker could not start: ${run.error.message})`);
      continue;
    }
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const found = [...output.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1] ?? '?';
    if (run.status !== 0 || /^Error:/m.test(output)) {
      failed += 1;
      console.error(`${name} with ${configName}: FAILED in ${seconds}s (${found} distinct states)`);
      const lines = output.split('\n').filter((line) => /^(Error|The following|Invariant|Temporal|Deadlock)/.test(line));
      for (const line of lines.slice(0, 6)) console.error(`  ${line}`);
      if (lines.length === 0) console.error(output.split('\n').slice(-12).join('\n'));
    } else {
      console.log(`${name} with ${configName}: ${found} distinct states, ${seconds}s`);
    }
  }
}

if (failed > 0) {
  console.error(`${failed} of ${checks} model check(s) failed`);
  process.exit(1);
}
console.log(`${checks} model check(s) passed`);
