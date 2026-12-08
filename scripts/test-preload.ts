import { relative, resolve } from 'node:path';
import { DOM_BY_IMPORTS_ENV, DOM_FILES_ENV, ROOT_ENV, domTests } from './test-run.ts';

if (process.env[ROOT_ENV] === undefined) {
  throw new Error('Run the tests with `bun run test [paths]`: it starts each file in a process of its own, with a temporary folder of its own and a path the agent programs are not on.');
}

const root = resolve(import.meta.dir, '..');
const file = relative(root, Bun.main);
const getsDom = process.env[DOM_BY_IMPORTS_ENV] === '1' ? domTests(root, [file]).has(file) : new Set((process.env[DOM_FILES_ENV] ?? '').split('\n')).has(file);
if (getsDom) await import('../src/test/setup.ts');
