import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'bun:test';
import { repositoryPaths, repoInfo, repoInfoUncached } from '../../git.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'sakuban-repo-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'spec.md'), '# A\n');
  return root;
}

function git(root: string, args: string[]): void {
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

const OPS = ['init', 'commit', 'branch', 'remove-git', 'reinit', 'bare', 'unbare'] as const;

function apply(root: string, op: (typeof OPS)[number], step: number): void {
  try {
    if (op === 'init' || op === 'reinit') git(root, ['init', '-q', '-b', 'main']);
    if (op === 'commit') {
      writeFileSync(join(root, 'spec.md'), `# A\n\nChange ${step}.\n`);
      git(root, ['add', '-A']);
      git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `change ${step}`]);
    }
    if (op === 'branch') git(root, ['checkout', '-q', '-b', `branch-${step}`]);
    if (op === 'remove-git') rmSync(join(root, '.git'), { recursive: true, force: true });
    if (op === 'bare') git(root, ['config', 'core.bare', 'true']);
    if (op === 'unbare') git(root, ['config', 'core.bare', 'false']);
  } catch {}
}

async function expectCachedToMatchFresh(root: string): Promise<void> {
  const cached = await repoInfo(root);
  expect(cached).toEqual(await repoInfoUncached(root));
}

function pathsOf(repo: Awaited<ReturnType<typeof repoInfoUncached>>) {
  return repo ? { toplevel: repo.toplevel, commonDir: repo.commonDir, gitDir: repo.gitDir, prefix: repo.prefix } : null;
}

describe('the repository paths a server keeps', () => {
  it('matches a fresh probe after any sequence of repository changes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...OPS), { minLength: 1, maxLength: 3 }), async (sequence) => {
        const root = workspace();
        let step = 0;
        for (const op of sequence) {
          step += 1;
          apply(root, op, step);
          const fresh = await repoInfoUncached(root);
          expect(await repoInfo(root)).toEqual(fresh);
          expect(await repositoryPaths(root)).toEqual(pathsOf(fresh));
        }
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('notices a repository that appears, gains commits, changes branch and loses its history', async () => {
    const root = workspace();
    expect(await repoInfo(root)).toBeNull();
    git(root, ['init', '-q', '-b', 'main']);
    expect(await repoInfo(root)).toMatchObject({ head: null, branch: 'main' });
    writeFileSync(join(root, 'spec.md'), '# A\n\nFirst.\n');
    git(root, ['add', '-A']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    const committed = await repoInfo(root);
    expect(committed?.head).toMatch(/^[0-9a-f]{40,64}$/);
    git(root, ['checkout', '-q', '-b', 'elsewhere']);
    expect(await repoInfo(root)).toMatchObject({ branch: 'elsewhere' });
    await expect(repoInfoUncached(root)).resolves.toMatchObject({ branch: 'elsewhere' });
    rmSync(join(root, '.git'), { recursive: true, force: true });
    expect(await repoInfo(root)).toBeNull();
  }, 30_000);

  it('notices a worktree added and removed while the server runs', async () => {
    const root = workspace();
    git(root, ['init', '-q', '-b', 'main']);
    writeFileSync(join(root, 'spec.md'), '# A\n\nFirst.\n');
    git(root, ['add', '-A']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    const before = await repoInfo(root);
    const dir = `${root}-worktree`;
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    git(root, ['worktree', 'add', '-q', '--detach', '--', dir, 'HEAD']);
    await expectCachedToMatchFresh(root);
    git(root, ['worktree', 'remove', '--force', '--', dir]);
    await expectCachedToMatchFresh(root);
    await expect(repoInfo(root)).resolves.toEqual(before);
  }, 30_000);

  it('notices a repository started inside the folder it found a parent repository for', async () => {
    const root = workspace();
    git(root, ['init', '-q', '-b', 'main']);
    const inner = join(root, 'sub');
    mkdirSync(inner);
    writeFileSync(join(inner, 'spec.md'), '# B\n');
    git(root, ['add', '-A']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    expect((await repoInfo(inner))?.prefix).toBe('sub/');
    git(inner, ['init', '-q', '-b', 'nested']);
    await expectCachedToMatchFresh(inner);
    expect((await repoInfo(inner))?.prefix).toBe('');
  }, 30_000);

  it('notices a worktree whose .git file was deleted, and one whose .git file points elsewhere', async () => {
    const root = workspace();
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    const dir = `${root}-worktree`;
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    git(root, ['worktree', 'add', '-q', '--detach', '--', dir, 'HEAD']);
    expect(await repoInfo(dir)).not.toBeNull();
    rmSync(join(dir, '.git'));
    await expectCachedToMatchFresh(dir);
    expect(await repoInfo(dir)).toBeNull();

    const first = `${root}-first`;
    const second = `${root}-second`;
    cleanups.push(() => rmSync(first, { recursive: true, force: true }));
    cleanups.push(() => rmSync(second, { recursive: true, force: true }));
    git(root, ['worktree', 'add', '-q', '--detach', '--', first, 'HEAD']);
    git(root, ['worktree', 'add', '-q', '--detach', '--', second, 'HEAD']);
    const before = await repoInfo(second);
    writeFileSync(join(second, '.git'), readFileSync(join(first, '.git'), 'utf8'));
    const now = await repoInfoUncached(second);
    expect(now?.gitDir).not.toBe(before?.gitDir);
    await expect(repoInfo(second)).resolves.toEqual(now);
  }, 30_000);

  it('lets go of paths when the folder itself disappears', async () => {
    const root = workspace();
    git(root, ['init', '-q', '-b', 'main']);
    const sub = join(root, 'sub');
    mkdirSync(sub);
    writeFileSync(join(sub, 'spec.md'), '# B\n');
    expect((await repositoryPaths(sub))?.prefix).toBe('sub/');
    rmSync(sub, { recursive: true, force: true });
    expect(await repositoryPaths(sub)).toBeNull();
    expect(await repoInfoUncached(sub)).toBeNull();
    expect(await repoInfo(sub)).toBeNull();
  }, 30_000);

  it('lets go of paths when a symlinked folder is pointed at another repository', async () => {
    const first = workspace();
    const second = workspace();
    for (const root of [first, second]) {
      git(root, ['init', '-q', '-b', 'main']);
      git(root, ['add', '-A']);
      git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    }
    const link = join(first, '..', `link-${process.pid}`);
    cleanups.push(() => rmSync(link, { force: true }));
    symlinkSync(first, link);
    expect((await repositoryPaths(link))?.toplevel).toBe(realpathSync(first));
    rmSync(link);
    symlinkSync(second, link);
    const fresh = await repoInfoUncached(link);
    expect(await repositoryPaths(link)).toEqual(pathsOf(fresh));
    expect((await repositoryPaths(link))?.toplevel).toBe(realpathSync(second));
  }, 30_000);

  it('lets go of paths when the repository becomes bare and takes them again when it is not', async () => {
    const root = workspace();
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first']);
    expect(await repositoryPaths(root)).not.toBeNull();
    git(root, ['config', 'core.bare', 'true']);
    expect(await repositoryPaths(root)).toBeNull();
    expect(await repoInfoUncached(root)).toBeNull();
    expect(await repoInfo(root)).toBeNull();
    git(root, ['config', 'core.bare', 'false']);
    expect(await repositoryPaths(root)).toEqual(pathsOf(await repoInfoUncached(root)));
  }, 30_000);
});
