import { execFile } from 'node:child_process';
import type { Writable } from 'node:stream';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Commit, GitState, RepositoryState } from '../src/core/types.ts';
import type { ServerContext } from './context.ts';
import { serial } from './serial.ts';

interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

interface GitOptions {
  input?: string;
  env?: Record<string, string | undefined>;
}

function gitEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' };
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function gitProcess(cwd: string, args: string[], input: string | undefined, env?: Record<string, string | undefined>): Promise<{ stdout: Buffer; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: 256 * 1024 * 1024, env: gitEnv(env), encoding: 'buffer' },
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

export async function git(cwd: string, args: string[], input?: string | GitOptions): Promise<GitResult> {
  const options: GitOptions = typeof input === 'string' ? { input } : (input ?? {});
  const result = await gitProcess(cwd, args, options.input, options.env);
  return { stdout: result.stdout.toString('utf8'), stderr: result.stderr, code: result.code };
}

function closeStdin(stdin: Writable | null | undefined, input: string | undefined): void {
  if (!stdin) return;
  stdin.on('error', () => undefined);
  if (input === undefined || input === '') stdin.end();
  else stdin.end(input);
}

class GitError extends Error {
  constructor(
    public args: string[],
    public stderr: string,
    public code: number
  ) {
    super(`git ${args.find((a) => !a.startsWith('-')) ?? args[0]} failed: ${stderr.trim() || `exit ${code}`}`);
  }
}

export async function gitOk(cwd: string, args: string[], input?: string | GitOptions): Promise<string> {
  const result = await git(cwd, args, input);
  if (result.code !== 0) throw new GitError(args, result.stderr || result.stdout, result.code);
  return result.stdout.replace(/\n$/, '');
}

const LOCK_ERROR =
  /\.lock'?: File exists|Unable to create '[^']*\.lock'|cannot lock ref|could not lock config file|Another git process seems to be running/i;

function isLockError(error: unknown): boolean {
  return error instanceof GitError && LOCK_ERROR.test(error.stderr);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

export function withRepoLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  return serial(`repo:${key}`, task);
}

type RepoOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface RepoInfo {
  toplevel: string;
  commonDir: string;
  gitDir: string;
  prefix: string;
  head: string | null;
  branch: string | null;
  operation: RepoOperation | null;
}

export interface RepoPaths {
  toplevel: string;
  commonDir: string;
  gitDir: string;
  prefix: string;
}

type RepoState = Pick<RepoInfo, 'head' | 'branch' | 'operation'>;

interface ConfigText {
  path: string;
  text: string | null;
}

interface KnownRepoPaths {
  paths: RepoPaths;
  from: string;
  absent: string[];
  marker: string;
  markerKind: 'dir' | 'file';
  markerText: string | null;
  configs: ConfigText[];
}

const REPO_PATHS_LIMIT = 256;
const repoPaths = new Map<string, KnownRepoPaths>();

function markerState(path: string): { kind: 'dir' | 'file'; text: string | null } | null {
  try {
    const info = lstatSync(path);
    if (info.isDirectory()) return { kind: 'dir', text: null };
    return { kind: 'file', text: readFileSync(path, 'utf8') };
  } catch {
    return null;
  }
}

function fileText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function configTexts(paths: RepoPaths): ConfigText[] {
  const files = new Set([join(paths.gitDir, 'config'), join(paths.commonDir, 'config'), join(paths.gitDir, 'config.worktree')]);
  return [...files].map((path) => ({ path, text: fileText(path) }));
}

function remember(root: string, paths: RepoPaths): void {
  let from: string;
  try {
    from = realpathSync(root);
  } catch {
    return;
  }
  const top = paths.toplevel;
  const below = relative(top, from);
  if (below.startsWith('..') || isAbsolute(below)) return;
  const absent: string[] = [];
  for (let dir = from; dir !== top; dir = dirname(dir)) {
    if (dirname(dir) === dir) return;
    absent.push(join(dir, '.git'));
  }
  const marker = join(top, '.git');
  const state = markerState(marker);
  if (!state) return;
  if (repoPaths.size >= REPO_PATHS_LIMIT) repoPaths.clear();
  repoPaths.set(root, { paths, from, absent, marker, markerKind: state.kind, markerText: state.text, configs: configTexts(paths) });
}

function sameRoot(root: string, from: string): boolean {
  try {
    return realpathSync(root) === from;
  } catch {
    return false;
  }
}

function knownPaths(root: string): RepoPaths | null {
  const known = repoPaths.get(root);
  if (!known) return null;
  const state = markerState(known.marker);
  const stands =
    sameRoot(root, known.from) &&
    existsSync(known.paths.gitDir) &&
    existsSync(known.paths.toplevel) &&
    state !== null &&
    state.kind === known.markerKind &&
    state.text === known.markerText &&
    known.absent.every((path) => !existsSync(path)) &&
    known.configs.every((config) => fileText(config.path) === config.text);
  if (stands) return known.paths;
  repoPaths.delete(root);
  return null;
}

function branchNameOf(ref: string): string | null {
  const name = ref.trim();
  return name === '' || name === 'HEAD' ? null : name;
}

async function readBranch(root: string): Promise<string | null> {
  const symbolic = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return symbolic.code === 0 ? symbolic.stdout.trim() : null;
}

async function readHead(root: string): Promise<Pick<RepoInfo, 'head' | 'branch'> | null> {
  try {
    const result = await git(root, ['rev-parse', 'HEAD^{commit}', '--abbrev-ref=loose', 'HEAD']);
    if (result.code === 0) {
      const [head = '', ref = ''] = result.stdout.split('\n');
      return { head: head.trim() || null, branch: ref.trim() === '' ? await readBranch(root) : branchNameOf(ref) };
    }
    return { head: null, branch: await readBranch(root) };
  } catch {
    return null;
  }
}

async function headBranchAndOperation(root: string, gitDir: string): Promise<RepoState | null> {
  const head = await readHead(root);
  return head ? { ...head, operation: operationIn(gitDir) } : null;
}

interface ProbedRepo {
  paths: RepoPaths;
  state: RepoState;
}

async function probeRepoState(root: string): Promise<ProbedRepo | null> {
  let result: GitResult;
  try {
    result = await git(root, [
      'rev-parse',
      '--is-inside-work-tree',
      '--show-toplevel',
      '--git-common-dir',
      '--absolute-git-dir',
      '--show-prefix',
      'HEAD^{commit}',
      '--abbrev-ref=loose',
      'HEAD',
    ]);
  } catch {
    return null;
  }
  const [inside, toplevel, common, gitDir, prefix = '', headLine = '', refLine = ''] = result.stdout.split('\n');
  if (inside !== 'true' || !toplevel) return null;
  const paths = { toplevel, commonDir: isAbsolute(common) ? common : resolve(root, common), gitDir, prefix };
  try {
    if (result.code === 0) {
      const branch = refLine.trim() === '' ? await readBranch(root) : branchNameOf(refLine);
      return { paths, state: { head: headLine.trim() || null, branch, operation: operationIn(gitDir) } };
    }
    return { paths, state: { head: null, branch: await readBranch(root), operation: operationIn(gitDir) } };
  } catch {
    return null;
  }
}

export async function repoInfo(root: string): Promise<RepoInfo | null> {
  const known = knownPaths(root);
  if (known) {
    const state = await headBranchAndOperation(root, known.gitDir);
    return state ? { ...known, ...state } : null;
  }
  const probed = await probeRepoState(root);
  if (!probed) return null;
  remember(root, probed.paths);
  return { ...probed.paths, ...probed.state };
}

async function probeRepoPaths(root: string): Promise<RepoPaths | null> {
  let result: GitResult;
  try {
    result = await git(root, ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--git-common-dir', '--absolute-git-dir', '--show-prefix']);
  } catch {
    return null;
  }
  if (result.code !== 0) return null;
  const [inside, toplevel, common, gitDir, prefix = ''] = result.stdout.split('\n');
  if (inside !== 'true' || !toplevel) return null;
  return { toplevel, commonDir: isAbsolute(common) ? common : resolve(root, common), gitDir, prefix };
}

export async function repositoryPaths(root: string): Promise<RepoPaths | null> {
  const known = knownPaths(root);
  if (known) return known;
  const paths = await probeRepoPaths(root);
  if (!paths) return null;
  remember(root, paths);
  return paths;
}

export async function repoInfoUncached(root: string): Promise<RepoInfo | null> {
  const probed = await probeRepoState(root);
  return probed ? { ...probed.paths, ...probed.state } : null;
}

export async function existingRefs(cwd: string, refs: string[]): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  const listed = await git(cwd, ['for-each-ref', '--format=%(refname)', '--', ...refs]);
  const present = new Set(listed.code === 0 ? listed.stdout.split('\n') : []);
  return new Set(refs.filter((ref) => present.has(ref)));
}

export async function headTreeAndBranch(cwd: string): Promise<{ head: string; tree: string; branch: string | null }> {
  const out = await gitOk(cwd, ['rev-parse', 'HEAD^{commit}', 'HEAD^{tree}', '--abbrev-ref=loose', 'HEAD']);
  const [head = '', tree = '', ref = ''] = out.split('\n');
  return { head, tree, branch: ref.trim() === '' ? await readBranch(cwd) : branchNameOf(ref) };
}

export function specRepoPath(ctx: ServerContext, repo: Pick<RepoInfo, 'prefix'>): string {
  return `${repo.prefix}${ctx.specDir}`.replace(/\/+$/, '');
}

export async function repositoryState(ctx: ServerContext, repo: RepoInfo | null, options: { passive?: boolean } = {}): Promise<RepositoryState> {
  const [git, runs] = await Promise.all([readGitState(ctx, repo), ctx.runsAvailability(repo, options)]);
  return { git, runs };
}

const OPERATION_SENTINELS = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

async function stamp(path: string): Promise<string> {
  try {
    const found = await stat(path);
    return `${found.mtimeMs}:${found.size}`;
  } catch {
    return '-';
  }
}

export async function repositoryMark(root: string, repo: RepoInfo | null): Promise<string> {
  if (!repo) return `none|${await stamp(join(root, '.git'))}`;
  const head = await readFile(join(repo.gitDir, 'HEAD'), 'utf8').then(
    (text) => text.trim(),
    () => ''
  );
  const ref = head.startsWith('ref: ') ? head.slice(5) : null;
  const marks = await Promise.all([
    ref ? stamp(join(repo.commonDir, ref)) : '-',
    stamp(join(repo.commonDir, 'packed-refs')),
    stamp(join(repo.gitDir, 'index')),
    ...OPERATION_SENTINELS.map((name) => stamp(join(repo.gitDir, name))),
  ]);
  return [head, ...marks].join('|');
}

function operationIn(gitDir: string): RepoOperation | null {
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) return 'rebase';
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'merge';
  if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
  if (existsSync(join(gitDir, 'REVERT_HEAD'))) return 'revert';
  return null;
}

function repoFromStatus(paths: RepoPaths, status: string): RepoInfo {
  let head: string | null = null;
  let branch: string | null = null;
  for (const record of status.split('\0')) {
    if (!record.startsWith('# ')) break;
    const [key, value] = record.slice(2).split(' ');
    if (key === 'branch.oid') head = value && /^[0-9a-f]{40,64}$/.test(value) ? value : null;
    else if (key === 'branch.head') branch = value && value !== '(detached)' ? value : null;
  }
  return { ...paths, head, branch, operation: operationIn(paths.gitDir) };
}

const DIRTY_RECORD = {
  '1': /^1 \S{2} \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s,
  '2': /^2 \S{2} \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s,
  u: /^u \S{2} \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s,
} as const;

function dirtySpecFilesFrom(status: string, prefix: string): string[] {
  const dirty = new Set<string>();
  const add = (path: string | undefined) => {
    if (path && path.startsWith(prefix) && /\.md$/i.test(path)) dirty.add(path.slice(prefix.length));
  };
  const records = status.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.startsWith('# ')) continue;
    if (record.startsWith('2 ')) {
      add(DIRTY_RECORD['2'].exec(record)?.[1]);
      add(records[++i]);
      continue;
    }
    const kind = record[0] as keyof typeof DIRTY_RECORD;
    const pattern = DIRTY_RECORD[kind];
    if (pattern) add(pattern.exec(record)?.[1]);
    else if (record.startsWith('? ')) add(record.slice(2));
  }
  return [...dirty].sort();
}

export async function worktreeStatus(ctx: ServerContext): Promise<{ repo: RepoInfo | null; git: GitState | null }> {
  const root = ctx.root;
  const paths = await repositoryPaths(root);
  if (!paths) return { repo: null, git: null };
  const status = await git(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--', ctx.specDir]).catch(() => null);
  if (!status || status.code !== 0) return { repo: null, git: null };
  const repo = repoFromStatus(paths, status.stdout);
  return { repo, git: { branch: repo.branch, head: repo.head, dirtySpecFiles: dirtySpecFilesFrom(status.stdout, `${specRepoPath(ctx, paths)}/`) } };
}

export async function readGitState(ctx: ServerContext, repo: RepoInfo | null): Promise<GitState | null> {
  if (!repo) return null;
  const status = await git(ctx.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ctx.specDir]);
  const specPrefix = `${specRepoPath(ctx, repo)}/`;
  const dirty = new Set<string>();
  const entries = status.stdout.split('\0').filter(Boolean);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    const paths = code.includes('R') || code.includes('C') ? [path, entries[++i]] : [path];
    for (const p of paths) {
      if (p && p.startsWith(specPrefix) && /\.md$/i.test(p)) dirty.add(p.slice(specPrefix.length));
    }
  }

  return {
    branch: repo.branch,
    head: repo.head,
    dirtySpecFiles: [...dirty].sort(),
  };
}

export async function userIdentity(cwd: string): Promise<{ name: string | null; email: string | null }> {
  const result = await git(cwd, ['config', '-z', '--get-regexp', '^user\\.(name|email)$']);
  if (result.code !== 0 && result.code !== 1) return { name: null, email: null };
  let name: string | null = null;
  let email: string | null = null;
  for (const entry of result.stdout.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? '' : entry.slice(newline + 1);
    if (key === 'user.name') name = value;
    else if (key === 'user.email') email = value;
  }
  return { name, email };
}

export async function commitIdentityEnv(cwd: string): Promise<Record<string, string>> {
  const identity = await userIdentity(cwd);
  const env: Record<string, string> = {};
  if (!identity.name?.trim()) {
    env.GIT_AUTHOR_NAME = 'Sakuban';
    env.GIT_COMMITTER_NAME = 'Sakuban';
  }
  if (!identity.email?.trim()) {
    env.GIT_AUTHOR_EMAIL = 'sakuban@localhost';
    env.GIT_COMMITTER_EMAIL = 'sakuban@localhost';
  }
  return env;
}

export const SAKUBAN_COMMIT_CONFIG = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

const COMMIT_FORMAT = '%H%x1f%h%x1f%an%x1f%aI%x1f%s';

export function parseCommitLine(line: string): Commit | null {
  const [sha, shortSha, author, date, ...subject] = line.split('\x1f');
  if (!sha || !/^[0-9a-f]{7,64}$/.test(sha)) return null;
  return { sha, shortSha, author, date, subject: subject.join('\x1f') };
}

export { COMMIT_FORMAT };

export async function readBlobs(cwd: string, specs: string[]): Promise<Array<string | null>> {
  if (specs.length === 0) return [];
  const result = await gitProcess(cwd, ['cat-file', '--batch'], specs.join('\n') + '\n');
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
      out.push(null);
      continue;
    }
    const size = Number(match[2]);
    out.push(match[1] === 'blob' ? buffer.subarray(offset, offset + size).toString('utf8') : null);
    offset += size + 1;
  }
  return out;
}
