// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Git, diffLines, worktreePathFor } from '../../lib/studio/git';
import { createNodeStudioHost } from '../support/nodeStudioHost';

const host = createNodeStudioHost();
const git = new Git(host);

let repo: string;
beforeEach(async () => {
  repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'sakuban-git-'))), 'project');
  await host.writeFile(repo, 'README.md', '# Project\n');
  await host.writeFile(repo, 'src/app.ts', 'export const answer = 41;\n');
  await git.initRepo(repo);
});

describe('studio git', () => {
  it('reads repository info and returns null outside a repository', async () => {
    const info = await git.repoInfo(join(repo, 'src'));
    expect(info?.root).toBe(repo);
    expect(info?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(await git.repoInfo(tmpdir())).toBeNull();
  });

  it('gives each card its own branch and worktree beside the repository', async () => {
    const wt = await git.createWorktree(repo, 'auth');
    expect(wt.branch).toBe('sakuban/auth');
    expect(wt.path).toBe(worktreePathFor(repo, 'auth'));
    expect(wt.path.startsWith(repo + '/')).toBe(false);
    expect(readFileSync(join(wt.path, 'src/app.ts'), 'utf8')).toContain('41');
    // Reattaching is idempotent.
    expect((await git.createWorktree(repo, 'auth')).path).toBe(wt.path);
  });

  it('reports added, modified and deleted files, then discards one', async () => {
    const wt = await git.createWorktree(repo, 'card');
    await host.writeFile(wt.path, 'src/app.ts', 'export const answer = 42;\n');
    await host.writeFile(wt.path, 'src/new.ts', 'export {};\n');
    await host.run('rm', ['README.md'], wt.path);

    const changes = await git.changes(wt.path, wt.baseCommit);
    const byPath = Object.fromEntries(changes.map((c) => [c.path, c]));
    expect(byPath['src/app.ts']).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    expect(byPath['src/new.ts']).toMatchObject({ status: 'added', additions: 1 });
    expect(byPath['README.md']).toMatchObject({ status: 'deleted' });
    const lines = diffLines(byPath['src/app.ts'].patch);
    expect(lines.find((l) => l.kind === 'add')).toMatchObject({ text: 'export const answer = 42;', newLine: 1 });
    expect(lines.find((l) => l.kind === 'del')).toMatchObject({ text: 'export const answer = 41;', oldLine: 1 });

    await git.discardFile(wt.path, wt.baseCommit, 'src/new.ts');
    await git.discardFile(wt.path, wt.baseCommit, 'README.md');
    const after = await git.changes(wt.path, wt.baseCommit);
    expect(after.map((c) => c.path)).toEqual(['src/app.ts']);
    expect(existsSync(join(wt.path, 'src/new.ts'))).toBe(false);
  });

  it('commits in the worktree and merges into the main checkout', async () => {
    const wt = await git.createWorktree(repo, 'feature');
    await host.writeFile(wt.path, 'src/app.ts', 'export const answer = 42;\n');
    const sha = await git.commitAll(wt.path, 'Fix the answer\n\nSakuban-Card: feature');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await git.commitAll(wt.path, 'nothing')).toBeNull();
    expect((await git.log(wt.path, wt.baseCommit)).map((c) => c.subject)).toEqual(['Fix the answer']);

    // The main checkout keeps uncommitted edits to other files through the merge.
    writeFileSync(join(repo, 'README.md'), '# Project (edited)\n');
    const merged = await git.merge(repo, wt.branch, 'Merge card feature');
    expect(merged.ok).toBe(true);
    expect(readFileSync(join(repo, 'src/app.ts'), 'utf8')).toContain('42');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('edited');

    await git.removeWorktree(repo, wt.path, wt.branch, true);
    expect(existsSync(wt.path)).toBe(false);
    expect(await git.branchExists(repo, wt.branch)).toBe(false);
  });

  it('aborts a conflicting merge and leaves the main checkout untouched', async () => {
    const wt = await git.createWorktree(repo, 'clash');
    await host.writeFile(wt.path, 'src/app.ts', 'export const answer = 43;\n');
    await git.commitAll(wt.path, 'Branch change');
    writeFileSync(join(repo, 'src/app.ts'), 'export const answer = 44;\n');
    await git.commitAll(repo, 'Main change');

    const result = await git.merge(repo, wt.branch, 'Merge');
    expect(result.ok).toBe(false);
    expect(readFileSync(join(repo, 'src/app.ts'), 'utf8')).toBe('export const answer = 44;\n');
    expect((await host.run('git', ['status', '--porcelain'], repo)).stdout).toBe('');
  });
});
