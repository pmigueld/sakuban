import { sectionSource } from '../src/core/edit.ts';
import { parseChapter, slugify } from '../src/core/parse.ts';
import type { Chapter, Commit, RepositoryState, Section, SectionVersion } from '../src/core/types.ts';
import { getSection, resolveStoredRef, splitRef } from '../src/core/workspace.ts';
import { route, type RouteModule } from './app.ts';
import { HttpError, type ServerContext } from './context.ts';
import { COMMIT_FORMAT, git, parseCommitLine, readBlobs, repositoryState, repoInfo, specRepoPath, withRepoLock } from './git.ts';
import { listSpecFiles, readSpecFile, safeSpecPath, workspaceOf } from './workspace.ts';

const LOG_LIMIT = 200;
const SECTION_LOG_LIMIT = 150;

export async function chapterHistory(ctx: ServerContext, pathInput: unknown): Promise<Commit[]> {
  const repo = await repoInfo(ctx.root);
  if (!repo?.head) return [];
  const spec = specRepoPath(ctx, repo);
  const args = ['--literal-pathspecs', 'log', `-n${LOG_LIMIT}`, `--format=${COMMIT_FORMAT}`];
  if (pathInput !== undefined && pathInput !== '') {
    args.push('--follow', '--', `${spec}/${safeSpecPath(pathInput)}`);
  } else {
    args.push('--', spec);
  }
  const result = await git(repo.toplevel, args);
  if (result.code !== 0) return [];
  return result.stdout
    .split('\n')
    .map(parseCommitLine)
    .filter((c): c is Commit => c !== null);
}

function findSection(chapter: Chapter, wanted: Section): Section | null {
  const byId = chapter.sections.find((s) => s.id === wanted.id);
  if (byId) return byId;
  const slug = slugify(wanted.title);
  const byTitle = chapter.sections.filter((s) => slugify(s.title) === slug);
  return byTitle.length === 1 ? byTitle[0] : null;
}

export async function sectionHistory(ctx: ServerContext, refInput: unknown): Promise<SectionVersion[]> {
  if (typeof refInput !== 'string' || !refInput.includes('#') || refInput.length > 1000) {
    throw new HttpError(400, 'ref must be a section ref such as 03-execution#runs');
  }
  let section: Section | null = null;
  let chapter: Chapter | null = null;
  const { chapterKey, sectionId } = splitRef(refInput);
  if (sectionId) {
    const file = await readSpecFile(ctx, `${chapterKey}.md`).catch(() => null);
    const parsed = file ? parseChapter(file) : null;
    const found = parsed?.sections.find((candidate) => candidate.id === sectionId);
    if (parsed && found) {
      section = found;
      chapter = parsed;
    }
  }
  if (!section || !chapter) {
    const ws = workspaceOf(ctx, await listSpecFiles(ctx));
    section = getSection(ws, refInput) ?? resolveStoredRef(ws, refInput);
    if (!section) throw new HttpError(404, `There is no section ${refInput} in the specification`);
    chapter = ws.chapterByKey.get(section.chapterKey)!;
  }
  const working: SectionVersion = { commit: null, title: section.title, source: sectionSource(chapter, section) };

  const repo = await repoInfo(ctx.root);
  if (!repo?.head) return [working];
  const spec = specRepoPath(ctx, repo);
  const log = await git(repo.toplevel, [
    '-c',
    'core.quotePath=false',
    '--literal-pathspecs',
    'log',
    '--follow',
    `-n${SECTION_LOG_LIMIT}`,
    '--name-status',
    '-M',
    `--format=%x1e${COMMIT_FORMAT}`,
    '--',
    `${spec}/${chapter.path}`,
  ]);
  if (log.code !== 0) return [working];

  const entries: Array<{ commit: Commit; path: string }> = [];
  for (const block of log.stdout.split('\x1e')) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const commit = lines.length > 0 ? parseCommitLine(lines[0]) : null;
    if (!commit) continue;
    const change = lines.slice(1).map((l) => l.split('\t'));
    const last = change[change.length - 1];
    if (!last || last[0].startsWith('D')) continue;
    entries.push({ commit, path: last[last.length - 1] });
  }

  const contents = await readBlobs(
    repo.toplevel,
    entries.map((e) => `${e.commit.sha}:${e.path}`)
  );
  const versions: SectionVersion[] = [];
  let previous: string | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const content = contents[i];
    if (content === null) continue;
    const path = entries[i].path.startsWith(`${spec}/`) ? entries[i].path.slice(spec.length + 1) : entries[i].path;
    const then = parseChapter({ path, content });
    const found = findSection(then, section);
    if (!found) continue;
    const source = sectionSource(then, found);
    if (source === previous) continue;
    previous = source;
    versions.push({ commit: entries[i].commit, title: found.title, source });
  }
  versions.reverse();
  if (versions.length === 0 || versions[0].source !== working.source) versions.unshift(working);
  return versions;
}

export async function checkpoint(
  ctx: ServerContext,
  messageInput: unknown,
  readState = async () => repositoryState(ctx, await repoInfo(ctx.root))
): Promise<{ commit: Commit } & RepositoryState> {
  if (typeof messageInput !== 'string' || !messageInput.trim()) throw new HttpError(400, 'A checkpoint needs a message');
  if (messageInput.length > 10_000) throw new HttpError(400, 'The message is too long');
  const repo = await repoInfo(ctx.root);
  if (!repo) throw new HttpError(409, 'This folder is not a git repository, so there is nothing to commit to.');
  if (repo.operation) throw new HttpError(409, `A ${repo.operation} is in progress. Finish it before making a checkpoint.`);
  const spec = specRepoPath(ctx, repo);
  const top = repo.toplevel;

  await withRepoLock(repo.commonDir, async () => {
    const add = await git(top, ['--literal-pathspecs', 'add', '-A', '--', spec]);
    if (add.code !== 0) throw new HttpError(500, `The specification could not be staged: ${add.stderr.trim()}`);
    const staged = await git(top, ['--literal-pathspecs', 'diff', '--cached', '--quiet', '--', spec]);
    if (staged.code === 0) throw new HttpError(409, 'The specification has no uncommitted changes to checkpoint.');
    const commit = await git(top, ['--literal-pathspecs', 'commit', '--quiet', '-m', messageInput.trim(), '--', spec], {
      env: { GIT_EDITOR: 'true' },
    });
    if (commit.code !== 0) {
      const detail = (commit.stderr || commit.stdout).trim();
      if (/tell me who you are|empty ident|user\.email|user\.name/i.test(detail)) {
        throw new HttpError(
          409,
          'Git does not know who you are. Set your name and email (git config --global user.name "…" and user.email "…"), then try again.'
        );
      }
      throw new HttpError(409, `git commit failed: ${detail || `exit ${commit.code}`}`);
    }
  });

  const head = await git(top, ['log', '-1', `--format=${COMMIT_FORMAT}`]);
  const commit = parseCommitLine(head.stdout.trim());
  if (!commit) throw new HttpError(500, 'The checkpoint was made but could not be read back');
  const { git: state, runs } = await readState();
  return { commit, git: state, runs };
}

export const register: RouteModule = (app, ctx, { watcher }) => {
  app.get('/api/history', route((req) => chapterHistory(ctx, req.query.path)));
  app.get('/api/history/section', route((req) => sectionHistory(ctx, req.query.ref)));
  app.post('/api/checkpoint', route((req) => checkpoint(ctx, (req.body ?? {}).message, watcher.flush)));
};
