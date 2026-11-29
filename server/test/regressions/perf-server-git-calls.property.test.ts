// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import {
  commitIdentityEnv,
  existingRefs,
  git,
  headTreeAndBranch,
  repositoryPaths,
  repoInfo,
  repoInfoUncached,
} from '../../git.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

function dir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function repo(): string {
  const root = dir('sakuban-calls-');
  writeFileSync(join(root, 'spec.md'), '# A\n');
  return root;
}

function run(cwd: string, args: string[], env: Record<string, string | undefined> = {}): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...GIT_ENV, ...env }, stdio: ['ignore', 'pipe', 'ignore'] });
}

function attempt(cwd: string, args: string[]): void {
  try {
    run(cwd, args);
  } catch {}
}

function commit(cwd: string, message: string): void {
  writeFileSync(join(cwd, 'spec.md'), `# A\n\n${message}.\n`);
  run(cwd, ['add', '-A']);
  run(cwd, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message]);
}

function init(cwd: string, branch: string, author = true): void {
  run(cwd, ['init', '-q', '-b', branch]);
  if (!author) return;
  run(cwd, ['config', 'user.name', 'Test Author']);
  run(cwd, ['config', 'user.email', 'author@example.com']);
}

async function oldHeadAndBranch(cwd: string): Promise<{ head: string | null; branch: string | null }> {
  const [head, branch] = await Promise.all([
    git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
  ]);
  return { head: head.code === 0 ? head.stdout.trim() : null, branch: branch.code === 0 ? branch.stdout.trim() : null };
}

async function oldPaths(cwd: string) {
  const result = await git(cwd, [
    'rev-parse',
    '--is-inside-work-tree',
    '--show-toplevel',
    '--git-common-dir',
    '--absolute-git-dir',
    '--show-prefix',
  ]);
  if (result.code !== 0) return null;
  const [inside, toplevel, common, gitDir, prefix = ''] = result.stdout.split('\n');
  if (inside !== 'true' || !toplevel) return null;
  return { toplevel, commonDir: isAbsolute(common) ? common : join(cwd, common), gitDir, prefix };
}

const branchName = fc
  .array(fc.constantFrom('a', 'Z', '0', '-', '_', '.', '/', 'ü', 'ñ', '@', '{', '}'), { minLength: 1, maxLength: 30 })
  .map((parts) => parts.join(''))
  .filter((name) => {
    try {
      execFileSync('git', ['check-ref-format', '--branch', name], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });

interface State {
  name: string;
  make(root: string): string;
}

const states: State[] = [
  { name: 'unborn', make: (root) => (init(root, 'main'), root) },
  {
    name: 'born',
    make: (root) => {
      init(root, 'main');
      commit(root, 'first');
      return root;
    },
  },
  {
    name: 'detached',
    make: (root) => {
      init(root, 'main');
      commit(root, 'first');
      run(root, ['checkout', '-q', '--detach']);
      return root;
    },
  },
  {
    name: 'orphan',
    make: (root) => {
      init(root, 'main');
      commit(root, 'first');
      run(root, ['checkout', '-q', '--orphan', 'fresh']);
      return root;
    },
  },
  {
    name: 'mid-merge',
    make: (root) => {
      init(root, 'main');
      commit(root, 'base');
      run(root, ['checkout', '-q', '-b', 'side']);
      commit(root, 'side');
      run(root, ['checkout', '-q', 'main']);
      commit(root, 'main');
      attempt(root, ['-c', 'commit.gpgsign=false', 'merge', '-q', 'side']);
      return root;
    },
  },
  {
    name: 'mid-rebase',
    make: (root) => {
      init(root, 'main');
      commit(root, 'base');
      run(root, ['checkout', '-q', '-b', 'side']);
      commit(root, 'side');
      run(root, ['checkout', '-q', 'main']);
      commit(root, 'main');
      attempt(root, ['rebase', 'main', 'side']);
      return root;
    },
  },
  {
    name: 'worktree',
    make: (root) => {
      init(root, 'main');
      commit(root, 'first');
      const other = `${root}-wt`;
      cleanups.push(() => rmSync(other, { recursive: true, force: true }));
      run(root, ['worktree', 'add', '-q', '-b', 'side/wt', '--', other, 'HEAD']);
      return other;
    },
  },
  {
    name: 'in a subdirectory',
    make: (root) => {
      init(root, 'main');
      commit(root, 'first');
      mkdirSync(join(root, 'sub'), { recursive: true });
      writeFileSync(join(root, 'sub', 'spec.md'), '# B\n');
      return join(root, 'sub');
    },
  },
  { name: 'not a repository', make: (root) => root },
];

describe('one git call answers what two used to, about HEAD', () => {
  it('gives the old head and branch for a repository in any of the states git allows', async () => {
    for (const state of states) {
      await fc.assert(
        fc.asyncProperty(fc.option(branchName, { nil: null }), async (name) => {
          const target = state.make(repo());
          if (name && ['born', 'detached', 'worktree'].includes(state.name)) {
            attempt(target, ['checkout', '-q', '-b', name]);
            attempt(target, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', `on ${name}`]);
          }
          const old = await oldHeadAndBranch(target);
          const fresh = await repoInfoUncached(target);
          const cached = await repoInfo(target);
          expect({ head: fresh?.head ?? null, branch: fresh?.branch ?? null }).toEqual(old);
          expect({ head: cached?.head ?? null, branch: cached?.branch ?? null }).toEqual(old);
          const paths = await oldPaths(target);
          expect(await repositoryPaths(target)).toEqual(paths);
          if (paths) expect(fresh).toMatchObject(paths);
          else expect(fresh).toBeNull();
        }),
        { numRuns: 3 }
      );
    }
  }, 120_000);

  it('gives the old short branch name for branches named like options and with unusual characters', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('--force', 'a/b/c', 'üñí-name--x', 'a.b', 'x@y', 'sakuban/run-1', 'main'), async (name) => {
        const root = repo();
        init(root, 'main');
        commit(root, 'first');
        if (name.startsWith('-')) {
          run(root, ['update-ref', `refs/heads/${name}`, 'HEAD']);
          run(root, ['symbolic-ref', 'HEAD', `refs/heads/${name}`]);
        } else {
          attempt(root, ['checkout', '-q', '-b', name]);
        }
        const old = await oldHeadAndBranch(root);
        const fresh = await repoInfoUncached(root);
        expect({ head: fresh?.head ?? null, branch: fresh?.branch ?? null }).toEqual(old);
        expect(old.branch).toBe(name);
      }),
      { numRuns: 7 }
    );
  }, 60_000);
});

describe('one git call answers what three used to, about a snapshot', () => {
  it('gives the old head, tree and branch for a born repository in any of its states', async () => {
    const born = states.filter((state) => ['born', 'detached', 'worktree'].includes(state.name));
    born.push({
      name: 'with a branch with slashes',
      make: (root) => {
        init(root, 'main');
        commit(root, 'first');
        run(root, ['checkout', '-q', '-b', 'feature/many/parts']);
        return root;
      },
    });
    for (const state of born) {
      const root = state.make(repo());
      const head = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout.trim();
      const tree = (await git(root, ['rev-parse', `${head}^{tree}`])).stdout.trim();
      const symbolic = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      expect(await headTreeAndBranch(root)).toEqual({ head, tree, branch: symbolic.code === 0 ? symbolic.stdout.trim() : null });
    }
  }, 60_000);

  it('refuses an unborn repository the way the old reads did', async () => {
    const root = repo();
    init(root, 'main');
    expect((await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).code).not.toBe(0);
    await expect(headTreeAndBranch(root)).rejects.toThrow(/rev-parse/);
  }, 30_000);
});

describe('one git call answers what two used to, about the author', () => {
  async function compareIdentity(local: string[] = [], global: string[] = [], include: string[] = []): Promise<void> {
    const root = repo();
    init(root, 'main', false);
    const home = dir('sakuban-home-');
    const globalFile = join(home, '.gitconfig');
    writeFileSync(globalFile, global.join('\n'));
    if (include.length > 0) {
      const target = join(home, 'included.gitconfig');
      writeFileSync(target, include.join('\n'));
      writeFileSync(globalFile, `[include]\n\tpath = ${target}\n`);
    }
    for (const line of local) {
      const cut = line.indexOf(' = ');
      run(root, ['config', line.slice(0, cut), line.slice(cut + 3)]);
    }
    const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = globalFile;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      const [name, email] = await Promise.all([
        git(root, ['config', '--get', 'user.name']),
        git(root, ['config', '--get', 'user.email']),
      ]);
      const old: Record<string, string> = {};
      if (name.code !== 0 || !name.stdout.trim()) {
        old.GIT_AUTHOR_NAME = 'Sakuban';
        old.GIT_COMMITTER_NAME = 'Sakuban';
      }
      if (email.code !== 0 || !email.stdout.trim()) {
        old.GIT_AUTHOR_EMAIL = 'sakuban@localhost';
        old.GIT_COMMITTER_EMAIL = 'sakuban@localhost';
      }
      expect(await commitIdentityEnv(root)).toEqual(old);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const shapes: Array<{ local?: string[]; global?: string[]; include?: string[] }> = [
    {},
    { local: ['user.name = Local Name'] },
    { local: ['user.email = local@example.com'] },
    { local: ['user.name = Local Name', 'user.email = local@example.com'] },
    { global: ['[user]', '\tname = Global Name'] },
    { global: ['[user]', '\tname = Global Name'], local: ['user.email = local@example.com'] },
    { global: ['[user]', '\tname = Global Name'], local: ['user.name = Local Name'] },
    { local: ['user.name = ', 'user.email = local@example.com'] },
    { local: ['user.name =    ', 'user.email = local@example.com'] },
    { local: ['user.name = Ünïcode Nàme', 'user.email = ünï@example.com'] },
    { include: ['[user]', '\tname = Included Name', '\temail = included@example.com'] },
    { local: ['user.name = First', 'user.name = Second'] },
    { global: ['[includeIf "gitdir:/nowhere/**"]', '\tpath = /nowhere/none'], local: ['user.name = Local Name'] },
    { local: ['user.name = Multi Line\nName', 'user.email = someone@example.com'] },
  ];

  it('names the same missing or present author for any shape of configuration', async () => {
    for (const shape of shapes) await compareIdentity(shape.local, shape.global, shape.include);
  }, 60_000);

  it('keeps a value that spans lines, as the old reads did', async () => {
    const root = repo();
    init(root, 'main', false);
    run(root, ['config', 'user.name', 'Multi Line\nName']);
    const old = await git(root, ['config', '--get', 'user.name']);
    expect(old.code).toBe(0);
    expect(old.stdout.trim()).toBe('Multi Line\nName');
    expect((await commitIdentityEnv(root)).GIT_AUTHOR_NAME).toBeUndefined();
  }, 30_000);
});

describe('one git call answers what one or two used to, about refs', () => {
  const refs = [
    'refs/heads/sakuban',
    'refs/heads/sakuban-runs',
    'refs/heads/sakuban/foo',
    'refs/heads/sakuban-runs-old',
    'refs/heads/other',
    'refs/tags/sakuban',
  ];

  const presents: string[][] = [
    [],
    ['refs/heads/sakuban'],
    ['refs/heads/sakuban-runs'],
    ['refs/heads/sakuban', 'refs/heads/sakuban-runs'],
    ['refs/heads/sakuban/foo'],
    ['refs/heads/sakuban-runs-old'],
    ['refs/tags/sakuban'],
    ['refs/heads/sakuban', 'refs/heads/sakuban/foo', 'refs/tags/sakuban'],
    refs,
  ];

  it('names exactly the refs the old per-ref reads found', async () => {
    for (const present of presents) {
      const root = repo();
      init(root, 'main');
      commit(root, 'first');
      for (const ref of present) attempt(root, ['update-ref', ref, 'HEAD']);
      const old = new Set<string>();
      for (const ref of refs) {
        if ((await git(root, ['rev-parse', '--verify', '--quiet', ref])).code === 0) old.add(ref);
      }
      expect(await existingRefs(root, refs)).toEqual(old);
    }
  }, 60_000);
});
