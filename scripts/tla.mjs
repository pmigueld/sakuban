#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = join(here, 'verify', 'tla');
const tlc = process.env.TLC ?? 'tlc';

const models = readdirSync(modelsDir)
  .filter((name) => name.endsWith('.tla'))
  .sort();

if (models.length === 0) {
  console.error(`no TLA+ models under ${modelsDir}`);
  process.exit(1);
}

let failed = 0;
for (const file of models) {
  const name = file.slice(0, -'.tla'.length);
  const config = join(modelsDir, `${name}.cfg`);
  if (!existsSync(config)) {
    console.error(`${name}: no ${name}.cfg beside it`);
    failed += 1;
    continue;
  }
  const meta = mkdtempSync(join(tmpdir(), 'sakuban-tla-'));
  const started = Date.now();
  const run = spawnSync(tlc, ['-workers', '2', '-cleanup', '-metadir', meta, '-config', config, file], {
    cwd: modelsDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  rmSync(meta, { recursive: true, force: true });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const found = [...output.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1] ?? '?';
  const violated = /^Error:/m.test(output) || run.status !== 0;
  if (violated) {
    failed += 1;
    console.error(`${name}: FAILED in ${seconds}s`);
    const lines = output.split('\n').filter((line) => /^(Error|The following|Invariant|Temporal|Deadlock)/.test(line));
    for (const line of lines.slice(0, 6)) console.error(`  ${line}`);
    if (lines.length === 0) console.error(output.split('\n').slice(-12).join('\n'));
  } else {
    console.log(`${name}: ${found} distinct states, ${seconds}s`);
  }
}

if (failed > 0) {
  console.error(`${failed} of ${models.length} model(s) failed`);
  process.exit(1);
}
console.log(`${models.length} model(s) checked`);
