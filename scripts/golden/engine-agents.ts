#!/usr/bin/env bun
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adapterCases } from './engine-agents/adapters.ts';
import { detectionCases } from './engine-agents/detection.ts';
import { parserCases } from './engine-agents/parsers.ts';
import { placeCases } from './engine-agents/places.ts';

const out = resolve(process.env.SAKUBAN_GOLDEN_DIR ?? join(import.meta.dirname, '../../crates/sakuban-engine/tests/golden'));
const scale = Number(process.env.SAKUBAN_GOLDEN_SCALE ?? 1);
mkdirSync(out, { recursive: true });

async function write(name: string, value: unknown, count: number): Promise<void> {
  const file = join(out, name);
  await Bun.write(file, `${JSON.stringify(value)}\n`);
  console.log(`${name}  ${count} cases  ${(Bun.file(file).size / 1024).toFixed(0)} KB`);
}

const wanted = process.argv.slice(2);
const asked = (name: string) => wanted.length === 0 || wanted.includes(name);

if (asked('parsers')) {
  const parsers = await parserCases(scale);
  await write('agents-parsers.json', parsers, parsers.cases.length);
}
if (asked('adapters')) {
  const adapters = await adapterCases(scale);
  const counts = Object.values(adapters).map((cases) => (Array.isArray(cases) ? cases.length : 0));
  await write('agents-adapters.json', adapters, counts.reduce((sum, count) => sum + count, 0));
}
if (asked('detection')) {
  const detection = await detectionCases();
  await write('agents-detection.json', detection, detection.scenarios.length + detection.found.cases.length + 1 + detection.docker.length);
}
if (asked('places')) {
  const places = await placeCases(scale);
  const { scenarios, hosts, guards, remotes, names, messages } = places;
  const count = [scenarios, hosts.cases, hosts.rules, guards, remotes, names, messages].reduce((sum, cases) => sum + cases.length, 0);
  await write('agents-places.json', places, count);
}
