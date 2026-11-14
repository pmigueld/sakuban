import { execFile } from 'node:child_process';
import type { Writable } from 'node:stream';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { Commit, GitState } from '../src/core/types.ts';
import type { ServerContext } from './context.ts';

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface GitOptions {
  input?: string;
  /** Extra environment, e.g. GIT_INDEX_FILE or an identity. Undefined values remove a variable. */
  env?: Record<string, string | undefined>;
}

/**
 * Every git call runs non-interactively, in English (so errors can be recognised) and without
 * optional locks, so reading status never takes the author's index lock.
 */
function gitEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' };
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

/** Runs git and resolves with its output and exit code. Never rejects on a non-zero exit. */
export function git(cwd: string, args: string[], input?: string | GitOptions): Promise<GitResult> {
  const options: GitOptions = typeof input === 'string' ? { input } : (input ?? {});
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: 256 * 1024 * 1024, env: gitEnv(options.env) },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string') {
          reject(error); // git itself could not be started
          return;
        }
        resolve({ stdout, stderr, code: error ? ((error as { code?: number }).code ?? 1) : 0 });
      }
    );
    closeStdin(child.stdin, options.input);
  });
}

/** Like `git` but returns stdout as bytes (for blob contents, whose sizes are in bytes). */
export function gitBuffer(cwd: string, args: string[], input?: string): Promise<{ stdout: Buffer; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: 256 * 1024 * 1024, env: gitEnv(), encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string') {
          reject(error);
          return;
        }
        resolve({ stdout, stderr: stderr.toString('utf8'), code: error ? ((error as { code?: number }).code ?? 1) : 0 });
      }
    );
    closeStdin(child.stdin, input);
  });
}

/**
 * Always closes a child's stdin, so a hook or credential helper waiting on it cannot hang the
 * server. Git often exits before reading anything; writing to its closed pipe then fails with
 * EPIPE, and an unhandled error on a stream would take the whole server down. Nothing is written
 * unless there is input, and a failed write is ignored: the exit code already tells the story.
 */
function closeStdin(stdin: Writable | null | undefined, input: string | undefined): void {
  if (!stdin) return;
  stdin.on('error', () => undefined);
  if (input === undefined || input === '') stdin.end();
  else stdin.end(input);
}

export class GitError extends Error {
  constructor(
    public args: string[],
    public stderr: string,
    public code: number
  ) {
    super(`git ${args.find((a) => !a.startsWith('-')) ?? args[0]} failed: ${stderr.trim() || `exit ${code}`}`);
  }
}

/** Runs git and returns stdout without its final newline, throwing GitError on failure. */
export async function gitOk(cwd: string, args: string[], input?: string | GitOptions): Promise<string> {
  const result = await git(cwd, args, input);
  if (result.code !== 0) throw new GitError(args, result.stderr || result.stdout, result.code);
  return result.stdout.replace(/\n$/, '');
}

const LOCK_ERROR =
  /\.lock'?: File exists|Unable to create '[^']*\.lock'|cannot lock ref|could not lock config file|Another git process seems to be running/i;

export function isLockError(error: unknown): boolean {
  return error instanceof GitError && LOCK_ERROR.test(error.stderr);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `gitOk`, retried with backoff while another git process (the author's editor, an agent) holds a lock. */
export async function gitRetry(cwd: string, args: string[], input?: string | GitOptions): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await gitOk(cwd, args, input);
    } catch (error) {
      if (attempt >= 6 || !isLockError(error)) throw error;
      await sleep(Math.min(100 * 2 ** attempt, 2000));
    }
  }
}

const repoQueues = new Map<string, Promise<unknown>>();

/**
 * Serialises Sakuban's own git writes per repository (keyed by the shared git directory), so two
 * runs starting at once never race each other for `index.lock`, `config.lock` or a ref lock.
 */
export function withRepoLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = repoQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.catch(() => undefined);
  repoQueues.set(key, tail);
  void tail.then(() => {
    if (repoQueues.get(key) === tail) repoQueues.delete(key);
  });
  return next;
}

export type RepoOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface RepoInfo {
  /** Absolute root of the working tree that contains the workspace. */
  toplevel: string;
  /** Absolute git directory shared by every worktree of the repository. */
  commonDir: string;
  /** Absolute git directory of this working tree. */
  gitDir: string;
  /** The workspace's path inside the repository, `''` or ending in `/` (e.g. `packages/app/`). */
  prefix: string;
  head: string | null;
  branch: string | null;
  /** An operation that left the repository half-way, if any. */
  operation: RepoOperation | null;
}

/** Facts about the repository holding `root`, or null when it is not inside a git working tree. */
export async function repoInfo(root: string): Promise<RepoInfo | null> {
  let result: GitResult;
  try {
    result = await git(root, ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--git-common-dir', '--absolute-git-dir', '--show-prefix']);
  } catch {
    return null;
  }
  if (result.code !== 0) return null;
  const [inside, toplevel, common, gitDir, prefix = ''] = result.stdout.split('\n');
  if (inside !== 'true' || !toplevel) return null;
  const commonDir = isAbsolute(common) ? common : resolve(root, common);
  const [head, branch] = await Promise.all([
    git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
  ]);
  let operation: RepoOperation | null = null;
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) operation = 'rebase';
  else if (existsSync(join(gitDir, 'MERGE_HEAD'))) operation = 'merge';
  else if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) operation = 'cherry-pick';
  else if (existsSync(join(gitDir, 'REVERT_HEAD'))) operation = 'revert';
  return {
    toplevel,
    commonDir,
    gitDir,
    prefix,
    head: head.code === 0 ? head.stdout.trim() : null,
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    operation,
  };
}

/** The spec folder as a path from the repository root, e.g. `spec` or `packages/app/spec`. */
export function specRepoPath(ctx: ServerContext, repo: Pick<RepoInfo, 'prefix'>): string {
  return `${repo.prefix}${ctx.specDir}`.replace(/\/+$/, '');
}

export async function isGitRepo(ctx: ServerContext): Promise<boolean> {
  try {
    const result = await git(ctx.root, ['rev-parse', '--is-inside-work-tree']);
    return result.code === 0 && result.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

const prefixCache = new Map<string, string>();

/** Branch, head commit and uncommitted chapters. null when the workspace is not a git repository. */
export async function getGitState(ctx: ServerContext): Promise<GitState | null> {
  if (!(await isGitRepo(ctx))) return null;
  let prefix = prefixCache.get(ctx.root);
  if (prefix === undefined) {
    prefix = (await git(ctx.root, ['rev-parse', '--show-prefix'])).stdout.trim();
    prefixCache.set(ctx.root, prefix);
  }
  const [branch, head, status] = await Promise.all([
    git(ctx.root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    git(ctx.root, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    git(ctx.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ctx.specDir]),
  ]);

  // Porcelain paths are relative to the repository root, whatever the working directory.
  const specPrefix = `${prefix}${ctx.specDir}/`;
  const dirty = new Set<string>();
  const entries = status.stdout.split('\0').filter(Boolean);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    // A rename is followed by a second entry holding the original path.
    const paths = code.includes('R') || code.includes('C') ? [path, entries[++i]] : [path];
    for (const p of paths) {
      if (p && p.startsWith(specPrefix) && /\.md$/i.test(p)) dirty.add(p.slice(specPrefix.length));
    }
  }

  return {
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    head: head.code === 0 ? head.stdout.trim() : null,
    dirtySpecFiles: [...dirty].sort(),
  };
}

/** Identity for commits Sakuban makes itself: the author's own when configured, a fallback otherwise. */
export async function commitIdentityEnv(cwd: string): Promise<Record<string, string>> {
  const [name, email] = await Promise.all([
    git(cwd, ['config', '--get', 'user.name']),
    git(cwd, ['config', '--get', 'user.email']),
  ]);
  const env: Record<string, string> = {};
  if (name.code !== 0 || !name.stdout.trim()) {
    env.GIT_AUTHOR_NAME = 'Sakuban';
    env.GIT_COMMITTER_NAME = 'Sakuban';
  }
  if (email.code !== 0 || !email.stdout.trim()) {
    env.GIT_AUTHOR_EMAIL = 'sakuban@localhost';
    env.GIT_COMMITTER_EMAIL = 'sakuban@localhost';
  }
  return env;
}

/** Options for commits that belong to Sakuban rather than the author: never signed, no hooks. */
export const SAKUBAN_COMMIT_CONFIG = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

const COMMIT_FORMAT = '%H%x1f%h%x1f%an%x1f%aI%x1f%s';

export function parseCommitLine(line: string): Commit | null {
  const [sha, shortSha, author, date, ...subject] = line.split('\x1f');
  if (!sha || !/^[0-9a-f]{7,64}$/.test(sha)) return null;
  return { sha, shortSha, author, date, subject: subject.join('\x1f') };
}

export { COMMIT_FORMAT };

/** One blob per request, read in a single `git cat-file --batch`. Missing objects come back as null. */
export async function readBlobs(cwd: string, specs: string[]): Promise<Array<string | null>> {
  if (specs.length === 0) return [];
  const result = await gitBuffer(cwd, ['cat-file', '--batch'], specs.join('\n') + '\n');
  if (result.code !== 0) throw new GitError(['cat-file', '--batch'], result.stderr, result.code);
  const out: Array<string | null> = [];
  const buffer = result.stdout;
  let offset = 0;
  for (let i = 0; i < specs.length; i++) {
    const newline = buffer.indexOf(10, offset);
    if (newline === -1) {
      out.push(null);
      continue;
    }
    const header = buffer.subarray(offset, newline).toString('utf8');
    offset = newline + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!match) {
      out.push(null); // "<spec> missing" or "ambiguous"
      continue;
    }
    const size = Number(match[2]);
    out.push(match[1] === 'blob' ? buffer.subarray(offset, offset + size).toString('utf8') : null);
    offset += size + 1;
  }
  return out;
}
