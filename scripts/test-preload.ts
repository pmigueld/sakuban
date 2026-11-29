import { setDefaultTimeout } from 'bun:test';
import { relative, resolve } from 'node:path';
import { ROOT_ENV, getsDom } from './test-run.ts';

if (process.env[ROOT_ENV] === undefined) {
  throw new Error('Run the tests with `bun run test [paths]`: it starts each file in a process of its own, with a temporary folder of its own and a path the agent programs are not on.');
}

setDefaultTimeout(30_000);

if (getsDom(relative(resolve(import.meta.dir, '..'), Bun.main))) await import('../src/test/setup.ts');
