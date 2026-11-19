/**
 * Specification edits that come from branches other than the author's own checkout.
 *
 * An agent in a chat harness works on a branch of its own. Rather than checking anything out, the
 * server compares that branch with where it left the author's commit (their merge base) and offers
 * its chapters section by section, as a run's proposals are offered. Nothing on the branch or in the
 * author's checkout changes. The author's decisions are kept in their own Sakuban folder, by branch,
 * because a branch name can come from anyone's repository and a decision is the author's alone.
 *
 * Reviewing these proposals is document work, so the routes answer the same whether this server runs
 * agents or only reads runs.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Express } from 'express';
import type { ProposalFile } from '../src/core/proposals.ts';
import type { BranchInfo, BranchProposals, ProposalDecision } from '../src/core/types.ts';
import { route, type RouteModule } from './app.ts';
import { HttpError, type ServerContext } from './context.ts';
import { git, gitOk, readBlobs, repoInfo, specRepoPath } from './git.ts';
import { serial } from './serial.ts';

/** The longest branch name a request may carry; a name is a path, so it is bounded like one. */
const MAX_BRANCH = 1024;
/** The longest proposal key, as a run's decisions allow. */
const MAX_KEY = 1000;
/** The most decisions one branch may carry, as a run's record allows. */
const MAX_DECISIONS = 5000;

/**
 * The namespaces the run engine makes branches in, see `branchName` there. A run's branch is
 * reviewed through its run, not as a branch of its own.
 */
const RUN_BRANCH = /^sakuban(?:\/|-runs\/|-run-)/;

/** Diff options shared by every comparison here: no colour, no external tools, renames detected. */
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M'];

/** Decisions per branch, by proposal key. A Map, so a branch named `__proto__` is an ordinary key. */
type Decisions = Map<string, Map<string, ProposalDecision>>;

function decisionsFile(ctx: ServerContext): string {
  return join(ctx.stateDir, 'branch-decisions.json');
}

/**
 * The decisions recorded so far. A damaged or hand-edited file leaves entries that are not decisions
 * out; anything that cannot be read at all counts as nothing decided yet.
 */
function readDecisions(ctx: ServerContext): Decisions {
  const all: Decisions = new Map();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(decisionsFile(ctx), 'utf8'));
  } catch {
    return all;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return all;
  for (const [branch, entries] of Object.entries(raw as Record<string, unknown>)) {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const decisions = new Map<string, ProposalDecision>();
    for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
      if (value === 'accepted' || value === 'declined') decisions.set(key, value);
    }
    if (decisions.size > 0) all.set(branch, decisions);
  }
  return all;
}

/** Writes the whole file through a temporary one, so a reader never sees half of it. */
function writeDecisions(ctx: ServerContext, all: Decisions): void {
  mkdirSync(ctx.stateDir, { recursive: true });
  const file = decisionsFile(ctx);
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const shaped = Object.fromEntries([...all].map(([branch, decisions]) => [branch, Object.fromEntries(decisions)]));
  writeFileSync(temp, `${JSON.stringify(shaped, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * A branch name from a request, checked the way git checks one. `--branch` takes the name as its
 * value, so a name starting with `-` is the value and never an option; git refuses it as a name all
 * the same. Every command after this addresses the name as `refs/heads/<name>`, an argument that can
 * never parse as an option.
 */
export async function validateBranchName(ctx: ServerContext, input: unknown): Promise<string> {
  if (typeof input !== 'string' || input === '' || input.length > MAX_BRANCH || /[\0\r\n]/.test(input)) {
    throw new HttpError(400, 'branch must name a local branch');
  }
  const result = await git(ctx.root, ['check-ref-format', '--branch', input]);
  if (result.code !== 0) throw new HttpError(400, 'branch must name a local branch');
  return input;
}

/** Where a branch left the author's commit, or null when they share no history. */
async function mergeBase(cwd: string, head: string, branch: string): Promise<string | null> {
  const result = await git(cwd, ['merge-base', head, `refs/heads/${branch}`]);
  const base = result.stdout.trim();
  return result.code === 0 && base !== '' ? base : null;
}

/** The repository paths of the specification files that differ between two commits. */
async function changedSpecPaths(cwd: string, base: string, tip: string, spec: string): Promise<string[]> {
  const result = await git(cwd, ['--literal-pathspecs', 'diff', ...DIFF_FLAGS, '--name-only', '-z', base, tip, '--', spec]);
  return result.code === 0 ? result.stdout.split('\0').filter(Boolean) : [];
}

interface ChangedFile {
  path: string;
  /** The path before a rename, else null. */
  oldPath: string | null;
  /** The status letter git gives it: `A`, `D`, `M`, `R`, `T`, … */
  status: string;
  binary: boolean;
}

/** Parses `diff --name-status -z` and `diff --numstat -z` into one list, as `diffFiles` does. */
function parseChangedFiles(names: string, numstat: string): ChangedFile[] {
  const binary = new Map<string, boolean>();
  const counts = numstat.split('\0');
  for (let i = 0; i < counts.length; i++) {
    const record = counts[i];
    if (!record) continue;
    const [added, removed, path] = record.split('\t');
    let target = path;
    if (path === '') {
      // A rename: the old and new paths follow as separate entries.
      i += 2;
      target = counts[i];
    }
    if (target === undefined) continue;
    binary.set(target, added === '-' && removed === '-');
  }

  const files: ChangedFile[] = [];
  const entries = names.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const status = entries[i];
    if (!status) continue;
    let path = entries[++i];
    let oldPath: string | null = null;
    if (status.startsWith('R') || status.startsWith('C')) {
      oldPath = path;
      path = entries[++i];
    }
    if (path === undefined) continue;
    files.push({ path, oldPath, status: status.charAt(0), binary: binary.get(path) ?? false });
  }
  return files;
}

async function changedFiles(cwd: string, base: string, tip: string, spec: string): Promise<ChangedFile[]> {
  const pathspec = ['--', spec];
  const [names, numstat] = await Promise.all([
    gitOk(cwd, ['--literal-pathspecs', 'diff', ...DIFF_FLAGS, '--name-status', '-z', base, tip, ...pathspec]),
    gitOk(cwd, ['--literal-pathspecs', 'diff', ...DIFF_FLAGS, '--numstat', '-z', base, tip, ...pathspec]),
  ]);
  return parseChangedFiles(names, numstat);
}

/** A chapter path as the interface names it, or null for a file that is not a chapter. */
function chapterPath(spec: string, path: string): string | null {
  return path.startsWith(`${spec}/`) && /\.md$/i.test(path) && !/[\n\0]/.test(path) ? path.slice(spec.length + 1) : null;
}

/** The specification files a branch changed, as it has them at `base` and at `tip`. */
async function proposalFiles(cwd: string, base: string, tip: string, spec: string): Promise<ProposalFile[]> {
  const wanted: Array<{ path: string; base: string | null; proposed: string | null }> = [];
  const want = (path: string | null, atBase: string | null, atTip: string | null) => {
    if (path !== null) wanted.push({ path, base: atBase, proposed: atTip });
  };
  for (const file of await changedFiles(cwd, base, tip, spec)) {
    if (file.binary) continue;
    if (file.oldPath !== null) {
      // A rename is the old chapter going and a new one arriving.
      want(chapterPath(spec, file.oldPath), `${base}:${file.oldPath}`, null);
      want(chapterPath(spec, file.path), null, `${tip}:${file.path}`);
    } else {
      want(
        chapterPath(spec, file.path),
        file.status === 'A' ? null : `${base}:${file.path}`,
        file.status === 'D' ? null : `${tip}:${file.path}`
      );
    }
  }
  const blobs = await readBlobs(cwd, wanted.flatMap((w) => [w.base, w.proposed]).filter((s): s is string => s !== null));
  let next = 0;
  return wanted.map((w) => ({
    path: w.path,
    base: w.base === null ? null : (blobs[next++] ?? null),
    proposed: w.proposed === null ? null : (blobs[next++] ?? null),
  }));
}

/**
 * Local branches, other than the author's own and the runs', that changed the specification since
 * they left the author's current commit. Newest tip first.
 */
export async function listBranches(ctx: ServerContext): Promise<BranchInfo[]> {
  const repo = await repoInfo(ctx.root);
  if (!repo?.head) return [];
  const spec = specRepoPath(ctx, repo);
  // The full ref name, not the short one: a tag of the same name would make the short name ambiguous.
  // The tip is sorted by its Unix time, since an ISO time carries an offset that text order ignores.
  const refs = await git(repo.toplevel, [
    'for-each-ref',
    '--format=%(refname)%1f%(objectname)%1f%(committerdate:iso-strict)%1f%(committerdate:unix)',
    'refs/heads/',
  ]);
  if (refs.code !== 0) return [];

  const found: Array<{ info: BranchInfo; at: number }> = [];
  for (const line of refs.stdout.split('\n')) {
    const [ref, tip, tipAt, unix] = line.split('\x1f');
    if (!ref?.startsWith('refs/heads/')) continue;
    const name = ref.slice('refs/heads/'.length);
    if (!tip || !tipAt || name === repo.branch || RUN_BRANCH.test(name)) continue;
    const base = await mergeBase(repo.toplevel, repo.head, name);
    if (base === null || base === tip) continue;
    const changed = await changedSpecPaths(repo.toplevel, base, tip, spec);
    if (changed.length === 0) continue;
    found.push({ info: { name, tip, tipAt, base, specFiles: changed.length }, at: Number(unix) || 0 });
  }
  return found
    .sort((a, b) => (a.at === b.at ? a.info.name.localeCompare(b.info.name) : b.at - a.at))
    .map((entry) => entry.info);
}

/** Each specification file a branch changed, as it was at the merge base and as the branch has it. */
export async function branchProposals(ctx: ServerContext, branchInput: unknown): Promise<BranchProposals> {
  const branch = await validateBranchName(ctx, branchInput);
  const repo = await repoInfo(ctx.root);
  if (!repo) throw new HttpError(409, 'This folder is not a git repository, so it has no branches.');
  if (!repo.head) throw new HttpError(409, 'The checkout has no commits yet.');
  const resolved = await git(repo.toplevel, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  const tip = resolved.stdout.trim();
  if (resolved.code !== 0 || tip === '') throw new HttpError(404, `There is no local branch named ${branch}.`);
  const base = await mergeBase(repo.toplevel, repo.head, branch);
  if (base === null) throw new HttpError(409, `${branch} shares no history with your current commit.`);
  return {
    branch,
    base,
    tip,
    files: await proposalFiles(repo.toplevel, base, tip, specRepoPath(ctx, repo)),
    decisions: Object.fromEntries(readDecisions(ctx).get(branch) ?? []),
  };
}

/** Records what the author decided about one of a branch's proposals, or forgets it when `decision` is null. */
export async function decideBranchProposal(
  ctx: ServerContext,
  body: unknown
): Promise<{ branch: string; decisions: Record<string, ProposalDecision> }> {
  const { branch: branchInput, key, decision } = (body ?? {}) as Record<string, unknown>;
  const branch = await validateBranchName(ctx, branchInput);
  if (typeof key !== 'string' || key === '' || key.length > MAX_KEY) throw new HttpError(400, 'key must name a proposal');
  if (decision !== null && decision !== 'accepted' && decision !== 'declined') {
    throw new HttpError(400, 'decision must be "accepted", "declined" or null');
  }
  // Read, change and write take turns, so two decisions made at once cannot lose each other.
  return serial(`branch-decisions:${ctx.stateDir}`, async () => {
    const all = readDecisions(ctx);
    const decisions = new Map(all.get(branch) ?? []);
    decisions.delete(key);
    if (decision !== null) decisions.set(key, decision);
    if (decisions.size > MAX_DECISIONS) throw new HttpError(400, 'Too many decisions are recorded for this branch');
    if (decisions.size === 0) all.delete(branch);
    else all.set(branch, decisions);
    writeDecisions(ctx, all);
    return { branch, decisions: Object.fromEntries(decisions) };
  });
}

export function registerBranches(app: Express, ctx: ServerContext): void {
  app.get('/api/branches', route(() => listBranches(ctx)));
  app.get('/api/branches/proposals', route((req) => branchProposals(ctx, req.query.branch)));
  app.post('/api/branches/proposals', route((req) => decideBranchProposal(ctx, req.body)));
}

export const register: RouteModule = (app, ctx) => registerBranches(app, ctx);
