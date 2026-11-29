// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { branchNameFor } from '../../runs/engine.ts';

const NAMESPACES = ['sakuban/', 'sakuban-runs/', 'sakuban-run-'];

const runId = fc.stringMatching(/^\d{8}-\d{9}-[0-9a-z]{6}$/);

const sectionId = fc.oneof(
  fc.string({ minLength: 0, maxLength: 80 }),
  fc.string({ unit: 'binary', maxLength: 80 }),
  fc.constantFrom('.lock', '..', 'a..b', '/', 'a/b/c', '@{1}', '.', '-', '--', '.lock.lock', 'a.lock', ' leading', 'trailing ', 'a b'),
  fc.array(fc.constantFrom('.', '-', 'a', 'Z', '0', '/', '{', '}', '@', '_'), { minLength: 1, maxLength: 60 }).map((parts) => parts.join(''))
);

describe('branch names are valid without asking git', () => {
  it('every name made from any section id passes git’s own check', () => {
    fc.assert(
      fc.property(fc.constantFrom(...NAMESPACES), sectionId, runId, (namespace, id, suffix) => {
        const name = branchNameFor(namespace, id, suffix);
        expect(() => execFileSync('git', ['check-ref-format', '--branch', name], { stdio: 'ignore' })).not.toThrow();
      }),
      { numRuns: 40 }
    );
  });
});
