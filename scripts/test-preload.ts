import { relative, resolve } from 'node:path';
import { DOM_FILES_ENV, ROOT_ENV } from './test-run.ts';

if (process.env[ROOT_ENV] === undefined) {
  throw new Error('Run the tests with `bun run test [paths]`: it starts each file in a process of its own, with a temporary folder of its own and a path the agent programs are not on.');
}

const domFiles = new Set((process.env[DOM_FILES_ENV] ?? '').split('\n'));
if (domFiles.has(relative(resolve(import.meta.dir, '..'), Bun.main))) await import('../src/test/setup.ts');
