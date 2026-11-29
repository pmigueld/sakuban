// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceFor } from '../../context.ts';

const real = (path: string) => realpathSync.native(path);

let base: string;

beforeAll(() => {
  base = real(mkdtempSync(join(tmpdir(), 'sakuban-folders-')));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = real(mkdtempSync(join(base, 'tree-')));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function repository(files: Record<string, string>): string {
  const root = tree(files);
  mkdirSync(join(root, '.git'));
  return root;
}

const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
const CHAPTER = '# Intro\n';

function specFolderName(): fc.Arbitrary<string[]> {
  return fc.array(name, { minLength: 1, maxLength: 2 });
}

const caseBlind = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'sakuban-case-'));
  mkdirSync(join(probe, 'CaseProbe'));
  const blind = existsSync(join(probe, 'caseprobe'));
  rmSync(probe, { recursive: true, force: true });
  return blind;
})();

describe('open the project when its specification folder is chosen (c5454c0)', () => {
  it('opens the repository that names the chosen folder as its specification, and leaves a folder nothing names alone', () => {
    fc.assert(
      fc.property(specFolderName(), fc.boolean(), (parts, named) => {
        const specDir = parts.join('/');
        const root = repository({
          [`${specDir}/01-intro.md`]: CHAPTER,
          ...(named ? { 'sakuban.config.json': JSON.stringify({ specDir }) } : {}),
        });
        const chosen = join(root, ...parts);
        const opensProject = named || specDir === 'spec';
        expect(workspaceFor(chosen), `${specDir} named=${named}`).toBe(opensProject ? root : resolve(chosen));
        expect(workspaceFor(`${chosen}/`)).toBe(opensProject ? root : resolve(`${chosen}/`));
      }),
      { numRuns: 30 }
    );
  });

  it('finds the chapters a specification folder keeps one folder down', () => {
    fc.assert(
      fc.property(name, name, (folder, chapter) => {
        const root = repository({ [`spec/${folder}/${chapter}.md`]: CHAPTER });
        expect(workspaceFor(join(root, 'spec'))).toBe(root);
      }),
      { numRuns: 15 }
    );
  });
});

describe('find a specification folder’s project by where the folder really is (d08e948)', () => {
  it('walks to the repository however deep the specification folder sits in it', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 14 }), name, (depth, leaf) => {
        const parts = Array.from({ length: depth }, (_, i) => `d${i}`);
        parts.push(leaf);
        const specDir = parts.join('/');
        const root = repository({ [`${specDir}/01-intro.md`]: CHAPTER, 'sakuban.config.json': JSON.stringify({ specDir }) });
        expect(workspaceFor(join(root, ...parts)), `depth ${depth}`).toBe(root);
      }),
      { numRuns: 20 }
    );
  });

  it('answers for a folder reached through a link as it does for the folder itself', () => {
    fc.assert(
      fc.property(name, name, (packageName, linkName) => {
        const foreign = repository({ [`${packageName}/spec/01-intro.md`]: CHAPTER });
        const outer = repository({
          'sakuban.config.json': JSON.stringify({ specDir: `${linkName}/spec` }),
          'readme.txt': 'outer\n',
        });
        symlinkSync(join(foreign, packageName), join(outer, linkName), 'dir');
        const project = join(foreign, packageName);
        expect(workspaceFor(join(foreign, packageName, 'spec'))).toBe(project);
        expect(workspaceFor(join(outer, linkName, 'spec'))).toBe(project);
      }),
      { numRuns: 15 }
    );
  });

  it.skipIf(!caseBlind)('knows the specification folder however its name is typed, where the disk does not tell the cases apart', () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), (upper) => {
        const typed = [...'spec'].map((letter, i) => (upper[i] ? letter.toUpperCase() : letter)).join('');
        const root = repository({ 'spec/01-intro.md': CHAPTER });
        expect(workspaceFor(join(root, typed)), typed).toBe(root);
      }),
      { numRuns: 15 }
    );
  });
});
