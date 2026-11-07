import { ProcessResult, StudioHost } from './host';

/**
 * Git operations behind the agent studio. Every card that gets an agent has its own branch
 * (`sakuban/<card-id>`) checked out in its own worktree next to the repository, so several
 * agents can change code in parallel without touching each other's files or the main checkout.
 */

export const BRANCH_PREFIX = 'sakuban/';

export class GitError extends Error {
  constructor(message: string, public result?: ProcessResult) {
    super(message);
    this.name = 'GitError';
  }
}

export interface RepoInfo {
  root: string;
  /** Branch checked out in the main worktree (null when detached). */
  branch: string | null;
  /** HEAD commit, or null in a repository without commits. */
  head: string | null;
}

export interface FileChange {
  path: string;
  /** Previous path for renames. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  binary: boolean;
  /** Unified diff of this file (from the `diff --git` line). */
  patch: string;
}

export function branchFor(cardId: string) {
  return `${BRANCH_PREFIX}${cardId}`;
}

/** Worktrees live beside the repository: `<parent>/.sakuban-worktrees/<repo>/<card-id>`. */
export function worktreePathFor(repoRoot: string, cardId: string) {
  const sep = repoRoot.includes('\\') && !repoRoot.includes('/') ? '\\' : '/';
  const parts = repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/);
  const name = parts.pop() || 'repo';
  return [...parts, '.sakuban-worktrees', name, cardId].join(sep);
}

export function relativeTo(root: string, path: string): string | null {
  const r = root.replace(/[\\/]+$/, '');
  if (path === r) return '';
  if (path.startsWith(`${r}/`) || path.startsWith(`${r}\\`)) return path.slice(r.length + 1).replace(/\\/g, '/');
  return null;
}

export class Git {
  constructor(private host: StudioHost) {}

  async raw(cwd: string, args: string[], options: { stdin?: string; timeoutMs?: number } = {}) {
    return this.host.run('git', args, cwd, { timeoutMs: 120_000, ...options });
  }

  async ok(cwd: string, args: string[], what: string, options?: { stdin?: string }) {
    const result = await this.raw(cwd, args, options);
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      throw new GitError(`${what} failed${detail ? `: ${detail}` : ''}`, result);
    }
    return result.stdout;
  }

  /** The repository containing `dir`, or null when it isn't in one (or git isn't installed). */
  async repoInfo(dir: string): Promise<RepoInfo | null> {
    let top: ProcessResult;
    try {
      top = await this.raw(dir, ['rev-parse', '--show-toplevel']);
    } catch {
      return null;
    }
    if (top.code !== 0) return null;
    const root = top.stdout.trim();
    const branch = await this.raw(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const head = await this.raw(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    return {
      root,
      branch: branch.code === 0 ? branch.stdout.trim() : null,
      head: head.code === 0 ? head.stdout.trim() : null,
    };
  }

  /** Commit arguments that work even when the user has no git identity configured. */
  private async identityArgs(cwd: string): Promise<string[]> {
    const email = await this.raw(cwd, ['config', 'user.email']);
    return email.code === 0 && email.stdout.trim() ? [] : ['-c', 'user.name=Sakuban', '-c', 'user.email=sakuban@localhost'];
  }

  /** Makes `dir` a repository with one commit of its current contents. */
  async initRepo(dir: string): Promise<RepoInfo> {
    await this.ok(dir, ['init'], 'git init');
    await this.ok(dir, ['add', '-A'], 'git add');
    await this.ok(dir, [...(await this.identityArgs(dir)), 'commit', '--allow-empty', '-m', 'Initial commit'], 'git commit');
    const info = await this.repoInfo(dir);
    if (!info) throw new GitError('The new repository could not be read.');
    return info;
  }

  async branchExists(root: string, branch: string) {
    return (await this.raw(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;
  }

  /** Paths of worktrees registered in the repository. */
  async worktrees(root: string): Promise<string[]> {
    const out = await this.ok(root, ['worktree', 'list', '--porcelain'], 'git worktree list');
    return out
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .map((l) => l.slice('worktree '.length));
  }

  /**
   * Creates (or reattaches) the card's worktree. A new branch starts from the main checkout's
   * HEAD; an existing branch is checked out as it is, so earlier work is kept.
   */
  async createWorktree(root: string, cardId: string): Promise<{ path: string; branch: string; baseCommit: string }> {
    const info = await this.repoInfo(root);
    if (!info?.head) throw new GitError('The repository has no commits yet. Commit something first.');
    const branch = branchFor(cardId);
    const path = worktreePathFor(info.root, cardId);
    const existing = (await this.worktrees(info.root)).includes(path);
    if (!existing) {
      await this.raw(info.root, ['worktree', 'prune']);
      const args = (await this.branchExists(info.root, branch))
        ? ['worktree', 'add', path, branch]
        : ['worktree', 'add', '-b', branch, path, info.head];
      await this.ok(info.root, args, 'Creating the worktree');
    }
    const base = (await this.raw(info.root, ['merge-base', info.head, branch])).stdout.trim() || info.head;
    return { path, branch, baseCommit: base };
  }

  /** Everything that differs between `base` and the worktree, committed or not. */
  async changes(worktree: string, base: string): Promise<FileChange[]> {
    // Stage everything so new files show up; the worktree belongs to the agent.
    await this.ok(worktree, ['add', '-A'], 'git add');
    const numstat = await this.ok(worktree, ['diff', '--cached', '-M', '--numstat', '-z', base], 'git diff');
    const patch = await this.ok(worktree, ['diff', '--cached', '-M', '--no-color', '--no-ext-diff', base], 'git diff');
    return parseChanges(numstat, patch);
  }

  /** Puts one file back the way it was at `base` (deleting it if it didn't exist). */
  async discardFile(worktree: string, base: string, path: string) {
    const existed = (await this.raw(worktree, ['cat-file', '-e', `${base}:${path}`])).code === 0;
    if (existed) await this.ok(worktree, ['checkout', base, '--', path], 'Restoring the file');
    else await this.ok(worktree, ['rm', '-f', '-q', '--', path], 'Removing the file');
  }

  /** Commits all changes in the worktree; null when there was nothing to commit. */
  async commitAll(worktree: string, message: string): Promise<string | null> {
    await this.ok(worktree, ['add', '-A'], 'git add');
    if ((await this.raw(worktree, ['diff', '--cached', '--quiet'])).code === 0) return null;
    await this.ok(worktree, [...(await this.identityArgs(worktree)), 'commit', '-q', '-F', '-'], 'git commit', {
      stdin: message,
    });
    return (await this.ok(worktree, ['rev-parse', 'HEAD'], 'git rev-parse')).trim();
  }

  async log(worktree: string, base: string): Promise<Array<{ sha: string; subject: string; at: string }>> {
    const out = await this.ok(worktree, ['log', '--format=%H%x1f%s%x1f%cI', `${base}..HEAD`], 'git log');
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [sha, subject, at] = l.split('\x1f');
        return { sha, subject, at };
      });
  }

  /**
   * Merges the card's branch into whatever the main checkout has checked out. On a conflict
   * the merge is aborted, so the main checkout is left exactly as it was.
   */
  async merge(root: string, branch: string, message: string): Promise<{ ok: true; sha: string } | { ok: false; error: string }> {
    const result = await this.raw(root, [...(await this.identityArgs(root)), 'merge', '--no-ff', '--no-edit', '-m', message, branch]);
    if (result.code !== 0) {
      await this.raw(root, ['merge', '--abort']);
      const detail = `${result.stdout}\n${result.stderr}`.trim();
      return { ok: false, error: detail || 'git merge failed' };
    }
    return { ok: true, sha: (await this.ok(root, ['rev-parse', 'HEAD'], 'git rev-parse')).trim() };
  }

  async removeWorktree(root: string, worktree: string, branch: string, deleteBranch: boolean) {
    await this.raw(root, ['worktree', 'remove', '--force', worktree]);
    await this.raw(root, ['worktree', 'prune']);
    if (deleteBranch) await this.raw(root, ['branch', '-D', branch]);
  }
}

/** Parses `git diff --numstat -z` plus the matching patch into per-file changes. */
export function parseChanges(numstatZ: string, patch: string): FileChange[] {
  const stats: Array<{ path: string; oldPath?: string; additions: number; deletions: number; binary: boolean }> = [];
  const parts = numstatZ.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const m = entry.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) continue;
    const binary = m[1] === '-';
    let path = m[3];
    let oldPath: string | undefined;
    if (path === '') {
      // Renames: "<add>\t<del>\t\0old\0new"
      oldPath = parts[++i];
      path = parts[++i];
    }
    stats.push({ path, oldPath, additions: binary ? 0 : Number(m[1]), deletions: binary ? 0 : Number(m[2]), binary });
  }

  const patches = patch.split(/^(?=diff --git )/m).filter((p) => p.startsWith('diff --git '));
  return stats.map((s) => {
    const filePatch =
      patches.find((p) => p.includes(` b/${s.path}\n`) || p.split('\n')[0].endsWith(` b/${s.path}`)) ?? '';
    const header = filePatch.split('\n@@')[0];
    const status: FileChange['status'] = s.oldPath
      ? 'renamed'
      : /^new file mode/m.test(header)
        ? 'added'
        : /^deleted file mode/m.test(header)
          ? 'deleted'
          : 'modified';
    return { ...s, status, patch: filePatch };
  });
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del' | 'hunk' | 'meta';
  text: string;
  oldLine?: number;
  newLine?: number;
}

/** Splits a file patch into displayable lines with old/new line numbers. */
export function diffLines(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const text of patch.split('\n')) {
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: 'hunk', text });
    } else if (!inHunk) {
      if (/^Binary files/.test(text)) lines.push({ kind: 'meta', text });
    } else if (text.startsWith('+')) {
      lines.push({ kind: 'add', text: text.slice(1), newLine: newNo++ });
    } else if (text.startsWith('-')) {
      lines.push({ kind: 'del', text: text.slice(1), oldLine: oldNo++ });
    } else if (text.startsWith(' ')) {
      lines.push({ kind: 'context', text: text.slice(1), oldLine: oldNo++, newLine: newNo++ });
    } else if (text.startsWith('\\')) {
      lines.push({ kind: 'meta', text });
    }
  }
  return lines;
}
