import { beforeAll, setDefaultTimeout } from 'bun:test';
import { relative, resolve } from 'node:path';
import { ROOT_ENV, ownRun } from './test-run.ts';

const ROOT = resolve(import.meta.dir, '..');
const DOM_FOLDERS = ['src/test/', 'bench/ui/'];
const WITHOUT_DOM = new Set([
  'src/test/core/workspace.test.ts',
  'src/test/invariants/history-turns.test.ts',
  'src/test/invariants/machines-bring-out.test.ts',
  'src/test/invariants/machines-column-align.test.ts',
  'src/test/invariants/machines-contents-move.test.ts',
  'src/test/invariants/machines-document-reveal.test.ts',
  'src/test/invariants/machines-edit-session.test.ts',
  'src/test/invariants/machines-gesture.test.ts',
  'src/test/invariants/machines-resource.test.ts',
  'src/test/invariants/machines-run-launch.test.ts',
  'src/test/invariants/machines-session.test.ts',
  'src/test/regressions/bugs-theme-build.property.test.ts',
]);

setDefaultTimeout(30_000);

if (process.env[ROOT_ENV] === undefined) Object.assign(process.env, ownRun().env);

const file = relative(ROOT, Bun.main);
if (DOM_FOLDERS.some((folder) => file.startsWith(folder)) && !WITHOUT_DOM.has(file)) await import('../src/test/setup.ts');

let files = 0;
beforeAll(() => {
  files += 1;
  if (files > 1) throw new Error('These test files share one global, so their mocks and DOM leak into each other: run them with `bun run test`, or pass --isolate or --parallel');
});
