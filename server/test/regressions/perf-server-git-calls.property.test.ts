// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileChange } from '../../../src/core/types.ts';
import {
  commitIdentityEnv,
  existingRefs,
  git,
  gitOk,
  headTreeAndBranch,
  repositoryPaths,
  repoInfo,
  repoInfoUncached,
  userIdentity,
} from '../../git.ts';
import { diffFiles } from '../../runs/engine.ts';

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

let refCheckDir = '';
function outsideRepository(): string {
  if (refCheckDir === '') {
    refCheckDir = mkdtempSync(join(tmpdir(), 'sakuban-ref-check-'));
    cleanups.push(() => {
      rmSync(refCheckDir, { recursive: true, force: true });
      refCheckDir = '';
    });
  }
  return refCheckDir;
}

function validBranchName(name: string): boolean {
  try {
    execFileSync('git', ['check-ref-format', '--branch', name], { cwd: outsideRepository(), stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const branchName = fc
  .array(fc.constantFrom('a', 'Z', '0', '-', '_', '.', '/', 'ü', 'ñ', '@', '{', '}'), { minLength: 1, maxLength: 30 })
  .map((parts) => parts.join(''));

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
          fc.pre(name === null || validBranchName(name));
          const target = state.make(repo());
          if (name && state.name === 'detached') {
            attempt(target, ['branch', name]);
          } else if (name && ['born', 'worktree'].includes(state.name)) {
            attempt(target, ['checkout', '-q', '-b', name]);
            attempt(target, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', `on ${name}`]);
          }
          const old = await oldHeadAndBranch(target);
          const fresh = await repoInfoUncached(target);
          const cached = await repoInfo(target);
          if (name && state.name === 'detached') {
            expect(old.head).not.toBeNull();
            expect(old.branch).toBeNull();
          }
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
    for (const name of ['--force', 'a/b/c', 'üñí-name--x', 'a.b', 'x@y', 'sakuban/run-1', 'main']) {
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
    }
  }, 60_000);

  it('gives the old branch when a ref named HEAD exists, beside it or as the branch', async () => {
    for (const ref of ['refs/tags/HEAD', 'refs/heads/HEAD', 'refs/remotes/HEAD', 'refs/HEAD']) {
      const root = repo();
      init(root, 'main');
      commit(root, 'first');
      run(root, ['update-ref', ref, 'HEAD']);
      const beside = await oldHeadAndBranch(root);
      const besideFresh = await repoInfoUncached(root);
      const besideCached = await repoInfo(root);
      expect({ head: besideFresh?.head ?? null, branch: besideFresh?.branch ?? null }).toEqual(beside);
      expect({ head: besideCached?.head ?? null, branch: besideCached?.branch ?? null }).toEqual(beside);
      const tree = (await git(root, ['rev-parse', `${beside.head}^{tree}`])).stdout.trim();
      expect(await headTreeAndBranch(root)).toEqual({ head: beside.head!, tree, branch: beside.branch });

      run(root, ['symbolic-ref', 'HEAD', ref]);
      const attach = await oldHeadAndBranch(root);
      const attachFresh = await repoInfoUncached(root);
      expect({ head: attachFresh?.head ?? null, branch: attachFresh?.branch ?? null }).toEqual(attach);
      expect(await headTreeAndBranch(root)).toEqual({ head: attach.head!, tree, branch: attach.branch });
    }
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
  interface Shape {
    local?: string[];
    global?: string[];
    include?: string[];
    condition?: string;
    rawLocal?: string;
  }

  async function compareIdentity(shape: Shape): Promise<void> {
    const root = repo();
    init(root, 'main', false);
    const home = dir('sakuban-home-');
    const globalFile = join(home, '.gitconfig');
    writeFileSync(globalFile, (shape.global ?? []).join('\n'));
    if (shape.include) {
      const target = join(home, 'included.gitconfig');
      writeFileSync(target, shape.include.join('\n'));
      const head = shape.condition ? `[includeIf "${shape.condition}"]` : '[include]';
      writeFileSync(globalFile, `${head}\n\tpath = ${target}\n`);
    }
    for (const line of shape.local ?? []) {
      const cut = line.indexOf(' = ');
      run(root, ['config', '--add', line.slice(0, cut), line.slice(cut + 3)]);
    }
    if (shape.rawLocal) appendFileSync(join(root, '.git', 'config'), shape.rawLocal);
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
      expect(await userIdentity(root)).toEqual({
        name: name.code === 0 ? name.stdout.replace(/\n$/, '') : null,
        email: email.code === 0 ? email.stdout.replace(/\n$/, '') : null,
      });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const shapes: Shape[] = [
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
    { include: ['[user]', '\tname = Conditional Name', '\temail = conditional@example.com'], condition: 'onbranch:main' },
    { include: ['[user]', '\tname = Unmatched Name'], condition: 'onbranch:elsewhere' },
    { local: ['user.name = First', 'user.name = Second'] },
    { local: ['user.name = Local Name'], rawLocal: '\n[user]\n\tname\n' },
    { global: ['[user]', '\tname = Global Name', '\temail = global@example.com'], rawLocal: '\n[user]\n\tname\n' },
    { local: ['user.name = Multi Line\nName', 'user.email = someone@example.com'] },
  ];

  it('names the same missing or present author for any shape of configuration', async () => {
    for (const shape of shapes) await compareIdentity(shape);
  }, 60_000);

  it('keeps a value that spans lines, as the old reads did', async () => {
    const root = repo();
    init(root, 'main', false);
    run(root, ['config', 'user.name', 'Multi Line\nName']);
    const old = await git(root, ['config', '--get', 'user.name']);
    expect(old.code).toBe(0);
    expect(old.stdout.trim()).toBe('Multi Line\nName');
    expect((await commitIdentityEnv(root)).GIT_AUTHOR_NAME).toBeUndefined();
    expect((await userIdentity(root)).name).toBe('Multi Line\nName');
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
    '--bogus',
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

describe('one git call answers what two used to, about a diff', () => {
  async function oldDiffFiles(cwd: string, base: string, head: string | null, pathspecs: string[]): Promise<FileChange[]> {
    const range = head ? [base, head] : [base];
    const [numstat, names] = await Promise.all([
      gitOk(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M', '--numstat', '-z', ...range, '--', ...pathspecs]),
      gitOk(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M', '--name-status', '-z', ...range, '--', ...pathspecs]),
    ]);
    const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
    const n = numstat.split('\0');
    for (let i = 0; i < n.length; i++) {
      const record = n[i];
      if (!record) continue;
      const [added, removed, path] = record.split('\t');
      let target = path;
      if (path === '') {
        i += 2;
        target = n[i];
      }
      if (target === undefined) continue;
      const binary = added === '-' && removed === '-';
      counts.set(target, { added: binary ? 0 : Number(added) || 0, removed: binary ? 0 : Number(removed) || 0, binary });
    }
    const files: FileChange[] = [];
    const t = names.split('\0');
    for (let i = 0; i < t.length; i++) {
      const code = t[i];
      if (!code) continue;
      let path = t[++i];
      let oldPath: string | undefined;
      if (code.startsWith('R') || code.startsWith('C')) {
        oldPath = path;
        path = t[++i];
      }
      if (path === undefined) break;
      const status: FileChange['status'] =
        code.startsWith('A') || code.startsWith('C') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
      const c = counts.get(path) ?? { added: 0, removed: 0, binary: false };
      files.push({ path, ...(oldPath && code.startsWith('R') ? { oldPath } : {}), status, added: c.added, removed: c.removed, binary: c.binary });
    }
    return files;
  }

  function baseRepo(): string {
    const root = repo();
    init(root, 'main');
    mkdirSync(join(root, 'dir'));
    mkdirSync(join(root, 'spec'));
    writeFileSync(join(root, 'a.txt'), 'one\ntwo\n');
    writeFileSync(join(root, 'b.txt'), 'bee\n');
    writeFileSync(join(root, 'dir', 'c.txt'), 'see\n');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, 2]));
    writeFileSync(join(root, 'spec', 'chapter.md'), '# A\n\nBody.\n');
    run(root, ['add', '-A']);
    run(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base']);
    return root;
  }

  const MUTATIONS: Record<string, (root: string, step: number) => void> = {
    change: (root, step) => writeFileSync(join(root, 'a.txt'), `one\n${step}\nthree\n`),
    add: (root, step) => writeFileSync(join(root, `new-${step}.txt`), `new ${step}\n`),
    delete: (root) => rmSync(join(root, 'b.txt'), { force: true }),
    rename: (root) => renameSync(join(root, 'b.txt'), join(root, 'dir', 'moved.txt')),
    'rename with edits': (root) => {
      renameSync(join(root, 'b.txt'), join(root, 'dir', 'moved.txt'));
      writeFileSync(join(root, 'dir', 'moved.txt'), 'bee\nmore\n');
    },
    binary: (root, step) => writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, step % 250])),
    mode: (root) => chmodSync(join(root, 'spec', 'chapter.md'), 0o755),
    unicode: (root, step) => writeFileSync(join(root, `üñí-${step}.txt`), 'unicode\n'),
    spaced: (root) => writeFileSync(join(root, 'with space.txt'), 'space\n'),
    symlink: (root) => symlinkSync('a.txt', join(root, 'link')),
    typechange: (root) => {
      rmSync(join(root, 'dir', 'c.txt'));
      symlinkSync(join(root, 'a.txt'), join(root, 'dir', 'c.txt'));
    },
    spec: (root, step) => writeFileSync(join(root, 'spec', 'chapter.md'), `# A\n\nBody ${step}.\n`),
  };

  async function compareAfter(root: string, apply: () => void): Promise<void> {
    try {
      apply();
    } catch {}
    run(root, ['add', '-A']);
    run(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'change', '--allow-empty']);
    const base = run(root, ['rev-parse', 'HEAD~1']).trim();
    expect(await diffFiles(root, base, 'HEAD', [])).toEqual(await oldDiffFiles(root, base, 'HEAD', []));
    expect(await diffFiles(root, base, 'HEAD', ['spec'])).toEqual(await oldDiffFiles(root, base, 'HEAD', ['spec']));
  }

  it('names the same files, statuses and counts for every kind of change', async () => {
    for (const apply of Object.values(MUTATIONS)) {
      const root = baseRepo();
      await compareAfter(root, () => apply(root, 1));
    }
  }, 120_000);

  it('counts a changed file whose name holds a tab, as the whole-diff parse does', async () => {
    const root = baseRepo();
    writeFileSync(join(root, 'a\tb.txt'), 'one\n');
    run(root, ['add', '-A']);
    run(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'tabbed']);
    const base = run(root, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(root, 'a\tb.txt'), 'one\ntwo\n');
    run(root, ['add', '-A']);
    run(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'tabbed change']);
    const files = await diffFiles(root, base, 'HEAD', []);
    expect(files.find((file) => file.path === 'a\tb.txt')).toMatchObject({ status: 'modified', added: 1, removed: 0, binary: false });
  }, 60_000);

  it('names the same files, statuses and counts for any change between two commits', async () => {
    const kinds = Object.keys(MUTATIONS);
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...kinds), { minLength: 1, maxLength: 6 }), async (sequence) => {
        const root = baseRepo();
        let step = 0;
        for (const kind of sequence) {
          step += 1;
          try {
            MUTATIONS[kind](root, step);
          } catch {}
        }
        run(root, ['add', '-A']);
        run(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'change', '--allow-empty']);
        const base = run(root, ['rev-parse', 'HEAD~1']).trim();
        expect(await diffFiles(root, base, 'HEAD', [])).toEqual(await oldDiffFiles(root, base, 'HEAD', []));
        expect(await diffFiles(root, base, 'HEAD', ['spec'])).toEqual(await oldDiffFiles(root, base, 'HEAD', ['spec']));
      }),
      { numRuns: 10 }
    );
  }, 120_000);

  it('names the same worktree changes against a base, and the same empty answer', async () => {
    const root = baseRepo();
    const base = run(root, ['rev-parse', 'HEAD']).trim();
    expect(await diffFiles(root, base, null, [])).toEqual(await oldDiffFiles(root, base, null, []));
    writeFileSync(join(root, 'a.txt'), 'one\nchanged\n');
    writeFileSync(join(root, 'dir', 'c.txt'), 'see\nmore\n');
    expect(await diffFiles(root, base, null, [])).toEqual(await oldDiffFiles(root, base, null, []));
    const caseOnly = baseRepo();
    const caseBase = run(caseOnly, ['rev-parse', 'HEAD']).trim();
    run(caseOnly, ['mv', 'a.txt', 'A.txt']);
    expect(await diffFiles(caseOnly, caseBase, null, [])).toEqual(await oldDiffFiles(caseOnly, caseBase, null, []));
  }, 60_000);
});
