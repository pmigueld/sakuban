/**
 * Where an isolated run's agent works, see spec/03-execution.md#isolation: a Docker volume with a
 * container for its tools, or a Docker Sandbox. Each is made from the run's branch, the agent's
 * work is committed inside it, and the result comes back to the author's machine as git objects
 * that are checked before they are put on the run's branch.
 *
 * One rule runs through this file: git is never run on the author's machine in a folder the agent
 * could write to. A folder's own git settings can name programs to run (`core.fsmonitor`, hooks,
 * filters), so everything the agent touched is read from inside, and only packed objects cross.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { IsolationMode, Run, RunIsolation } from '../../src/core/types.ts';
import type { LaunchIsolation } from '../agents.ts';
import type { ServerContext } from '../context.ts';
import { git, gitOk, withRepoLock, type RepoInfo } from '../git.ts';
import { dockerProgram, forgetIsolationReadiness, sbxProgram } from '../isolation.ts';

/** The folder inside a container where the run's clone lives. */
export const CONTAINER_WORKSPACE = '/work/repo';
/** An ordinary user in the default image (`node`); the tools never run as root. */
const CONTAINER_USER = '1000:1000';
/** The options every container Sakuban starts gets: no network, nothing added, nothing kept. */
const LOCKED_DOWN = ['--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];

const PLACE_NAME_RE = /^sakuban-\d{8}-\d{9}-[0-9a-z]{6}$/;

/** The name of a run's volume, container or sandbox: derived from its id, never from anything else. */
export function placeName(runId: string): string {
  const name = `sakuban-${runId}`;
  if (!PLACE_NAME_RE.test(name)) throw new Error(`Not a run id: ${runId}`);
  return name;
}

/** The name a record carries, checked: a record names the place its commands go to. */
function storedName(isolation: RunIsolation): string {
  const name = isolation.mode === 'container' ? isolation.volume : isolation.sandbox;
  if (!PLACE_NAME_RE.test(name)) throw new Error(`The run record names an unexpected ${isolation.mode}: ${name}`);
  return name;
}

// ───────────────────────────── Running docker and sbx ─────────────────────────────

interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/**
 * The environment the docker and sbx programs get: enough to find their own settings and daemon,
 * nothing of the author's session beyond that.
 */
function toolEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'];
  const env: NodeJS.ProcessEnv = {};
  for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

/** Runs a program with arguments, never through a shell. Never rejects on a non-zero exit. */
function run(file: string, args: string[], options: { input?: string | Buffer; timeoutMs?: number } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { env: toolEnv(), encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, timeout: options.timeoutMs ?? 120_000 },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string' && !('killed' in error && error.killed)) {
          reject(error); // the program itself could not be started
          return;
        }
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
        resolve({ code, stdout: stdout as Buffer, stderr: (stderr as Buffer).toString('utf8') });
      }
    );
    child.stdin?.end(options.input ?? '');
  });
}

/** Runs a program and throws, with its own words, when it fails. */
async function runOk(file: string, args: string[], what: string, options: { input?: string | Buffer; timeoutMs?: number } = {}): Promise<Buffer> {
  const ran = await run(file, args, options);
  if (ran.code !== 0) {
    const said = ran.stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join('; ');
    throw new Error(`${what} failed${said ? `: ${said}` : ` (exit ${ran.code})`}`);
  }
  return ran.stdout;
}

function requireDocker(ctx: ServerContext): string {
  const docker = dockerProgram(ctx);
  if (!docker) throw new Error('`docker` was not found');
  return docker;
}

function requireSbx(ctx: ServerContext): string {
  const sbx = sbxProgram(ctx);
  if (!sbx) throw new Error('`sbx` was not found');
  return sbx;
}

// ───────────────────────────── Git, on the author's side ─────────────────────────────

/**
 * The identity Sakuban's own commit inside a container or sandbox carries: the author's, as their
 * git settings say, since there are no settings inside.
 */
async function identityEnv(repoTop: string): Promise<Record<string, string>> {
  const [name, email] = await Promise.all([git(repoTop, ['config', '--get', 'user.name']), git(repoTop, ['config', '--get', 'user.email'])]);
  const who = name.code === 0 && name.stdout.trim() ? name.stdout.trim() : 'Sakuban';
  const where = email.code === 0 && email.stdout.trim() ? email.stdout.trim() : 'sakuban@localhost';
  return { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: where, GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: where };
}

/** The message on Sakuban's commit of what the agent left uncommitted, as `commitLeftovers` writes it. */
export function leftoversMessage(run: Run): string {
  const model = run.resolvedModel ?? run.model ?? 'default';
  return [
    `Sakuban: work ${run.agentLabel} left uncommitted`,
    '',
    `Sakuban-Run: ${run.id}`,
    `Sakuban-Section: ${run.sectionRef}`,
    `Sakuban-Revision: ${run.revision}`,
    `Sakuban-Model: ${model}`,
    '',
  ].join('\n');
}

/**
 * The script that commits what the agent left, run inside the container or sandbox with the
 * message on standard input. It is fixed text: nothing from the run is put into it. Hooks and the
 * file-system monitor the agent may have configured are turned off for each command, and a lock a
 * killed agent left behind is cleared. It prints `committed` when it made a commit.
 */
const COMMIT_INSIDE = [
  'set -e',
  'G="git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c commit.gpgsign=false"',
  'rm -f "$($G rev-parse --git-path index.lock)"',
  '$G add -A',
  'if ! $G diff --cached --quiet; then $G commit --no-verify -q -F - && echo committed; fi',
].join('\n');

/** A filter driver's settings, as git names them: `filter.<name>.<setting>`. */
const FILTER_SETTING = /^filter\.(.+)\.(?:smudge|clean|process|required)$/s;

/**
 * The `-c` settings for a host git command that checks out an isolated run's commits without the author
 * asking: landing them in the run's worktree, and the sandbox's staging copy. A commit can select any filter
 * driver the author configured, by name, in a `.gitattributes`, and a driver is a program the author's
 * machine would run on the agent's content. So every driver git can find here is emptied and marked optional,
 * which git reads as no filter at all, and submodule recursion is off, since a submodule's address comes from
 * the commit too. The file-system monitor is a program named by config, so it is off as well.
 *
 * Not for what the author does on purpose: applying a run's work to their own checkout keeps their filters,
 * which run there on their next `git status` anyway, and which a Git LFS repository needs to apply at all.
 *
 * The drivers are listed in `cwd` itself, which is where the command runs, so the list is the one that command
 * would have read: global and system settings, the repository's and any include. A driver whose name cannot be
 * written as a `-c` option is refused rather than left on, so the checkout does not go ahead.
 */
export async function checkoutGuards(cwd: string): Promise<string[]> {
  const listed = await git(cwd, ['config', '--includes', '-z', '--get-regexp', '^filter\\..*\\.(smudge|clean|process|required)$']);
  // Exit 1 is git's answer for no matching key; any other failure means the settings could not be read.
  if (listed.code !== 0 && !(listed.code === 1 && listed.stdout === '')) {
    throw new Error(`The git settings could not be read, so the checkout is not made: ${listed.stderr.trim() || `exit ${listed.code}`}`);
  }
  const names = new Set<string>();
  for (const entry of listed.stdout.split('\0')) {
    const key = entry.split('\n', 1)[0];
    const match = FILTER_SETTING.exec(key);
    if (match) names.add(match[1]);
  }
  const args = ['-c', 'submodule.recurse=false', '-c', 'core.fsmonitor=false'];
  for (const name of [...names].sort()) {
    if (name.includes('=')) {
      throw new Error(`The filter driver ${JSON.stringify(name)} has a name that cannot be turned off, so the checkout is not made`);
    }
    for (const setting of ['smudge=', 'clean=', 'process=', 'required=false']) args.push('-c', `filter.${name}.${setting}`);
  }
  return args;
}

/**
 * Puts a commit that came out of a container or sandbox on the run's branch: the objects are
 * fetched from a checked bundle or a staging repository into the author's repository, and the
 * run's worktree, which only Sakuban writes in, is moved to them. Answers the new head.
 *
 * The worktree is checked out with the author's filter drivers off (see `checkoutGuards`), so a commit that
 * selects one runs nothing on the author's machine.
 */
export async function landResult(repo: RepoInfo, run: Run, from: { bundle: string } | { repo: string; ref: string }): Promise<string> {
  const incoming = `refs/sakuban/incoming/${run.id}`;
  return withRepoLock(repo.commonDir, async () => {
    if ('bundle' in from) await gitOk(repo.toplevel, ['bundle', 'verify', '--quiet', from.bundle]);
    const source = 'bundle' in from ? from.bundle : from.repo;
    const refspec = 'bundle' in from ? `+HEAD:${incoming}` : `+${from.ref}:${incoming}`;
    await gitOk(repo.toplevel, ['-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', source, refspec]);
    try {
      const head = await gitOk(repo.toplevel, ['rev-parse', '--verify', `${incoming}^{commit}`]);
      if (run.worktreePath && !run.worktreeRemoved && existsSync(run.worktreePath)) {
        const guards = await checkoutGuards(run.worktreePath);
        await gitOk(run.worktreePath, ['-c', 'core.hooksPath=/dev/null', ...guards, 'reset', '--hard', '--quiet', head]);
      } else if (run.branch) {
        await gitOk(repo.toplevel, ['update-ref', `refs/heads/${run.branch}`, head]);
      }
      return head;
    } finally {
      await git(repo.toplevel, ['update-ref', '-d', incoming]);
    }
  });
}

// ───────────────────────────── The Pi extension ─────────────────────────────

/** Set by the desktop helper's build to the extension's source, which is not on disk beside it. */
declare const SAKUBAN_PI_EXTENSION: string | undefined;

function extensionSource(): string {
  if (typeof SAKUBAN_PI_EXTENSION === 'string') return SAKUBAN_PI_EXTENSION;
  return readFileSync(join(import.meta.dirname, '..', 'agents', 'pi-container-tools.ts'), 'utf8');
}

/**
 * The extension that sends Pi's tools into a run's container, written to the author's own folder
 * under a name made from its content, so Pi always loads the copy that matches this Sakuban.
 */
export function piExtensionFile(ctx: ServerContext): string {
  const source = extensionSource();
  const dir = join(ctx.home, 'pi');
  const file = join(dir, `container-tools-${createHash('sha256').update(source).digest('hex').slice(0, 16)}.ts`);
  if (!existsSync(file) || readFileSync(file, 'utf8') !== source) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, source, { mode: 0o600 });
    renameSync(temp, file);
    chmodSync(file, 0o600);
  }
  return file;
}

// ───────────────────────────── Containers ─────────────────────────────

/** Makes sure the image is there, pulling it once on the author's machine: the container has no network. */
async function ensureImage(docker: string, image: string, say: (text: string) => void): Promise<void> {
  if ((await run(docker, ['image', 'inspect', '--format', '{{.Id}}', image], { timeoutMs: 30_000 })).code === 0) return;
  say(`Pulling the image ${image} for the run's container; this happens once`);
  await runOk(docker, ['pull', '--quiet', image], `Pulling ${image}`, { timeoutMs: 30 * 60_000 });
}

/**
 * Makes a container run's volume: a clone of the run's branch, owned by the ordinary user the
 * tools run as. The branch travels as a bundle on standard input, so no folder of the author's is
 * ever mounted.
 */
async function makeContainerPlace(ctx: ServerContext, repo: RepoInfo, run: Run, say: (text: string) => void): Promise<RunIsolation> {
  const docker = requireDocker(ctx);
  const image = ctx.user.container.image;
  const volume = placeName(run.id);
  await ensureImage(docker, image, say);
  const bundle = (await runGitBuffer(repo.toplevel, ['bundle', 'create', '-', `refs/heads/${run.branch!}`])).stdout;
  await runOk(docker, ['volume', 'create', '--label', `sakuban.run=${run.id}`, volume], 'Making the volume');
  // The volume's root belongs to root when it is made. This one step runs as root, with no network,
  // to hand it to the tools' user; nothing of the run's is run by it.
  await runOk(docker, ['run', '--rm', '--network', 'none', '-v', `${volume}:/work`, '--entrypoint', 'chown', image, CONTAINER_USER, '/work'], 'Preparing the volume');
  const seed = 'set -e; cat > /tmp/base.bundle; git clone -q --branch "$1" /tmp/base.bundle /work/repo; git -C /work/repo remote remove origin';
  await runOk(
    docker,
    ['run', '--rm', '-i', ...LOCKED_DOWN, '--user', CONTAINER_USER, '-e', 'HOME=/tmp', '-v', `${volume}:/work`, '--entrypoint', 'sh', image, '-c', seed, 'sh', run.branch!],
    'Cloning the run’s branch into its volume',
    { input: bundle, timeoutMs: 10 * 60_000 }
  );
  say(`Made the volume ${volume} with a clone of ${run.branch}; its tools will run in ${image}, with no network`);
  return { mode: 'container', volume, image };
}

function runGitBuffer(cwd: string, args: string[]): Promise<Ran> {
  return run('git', ['-C', cwd, ...args], { timeoutMs: 10 * 60_000 }).then((ran) => {
    if (ran.code !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr.trim()}`);
    return ran;
  });
}

/** Why a container run is refused when its volume is gone. */
const VOLUME_GONE = 'the run’s volume has been removed';
/** Why it is refused when the volume is there but holds no clone of the run's work. */
const VOLUME_EMPTY = 'the run’s volume is empty, so it does not hold the run’s work';
/** Why it is refused when the volume's clone does not come from the run's base commit. The volume is kept: it may hold work. */
const VOLUME_WRONG = 'the run’s volume does not hold the run’s work';

/** Whether a named volume exists. Throws when Docker cannot say, rather than guessing either way. */
async function volumeExists(docker: string, name: string): Promise<boolean> {
  const ran = await run(docker, ['volume', 'inspect', name], { timeoutMs: 60_000 });
  if (ran.code === 0) return true;
  if (/no such volume/i.test(ran.stderr)) return false;
  throw new Error(`checking the run’s volume failed: ${ran.stderr.trim() || `exit ${ran.code}`}`);
}

/**
 * Reads what a volume holds at the workspace, from inside a container started on it: `missing` when
 * there is no clone, `holds` when the run's base commit ($1) is in the history of its HEAD, and
 * `other` when it is not. The branch is not what is checked: an agent may have switched branches,
 * and what is brought out is HEAD. Hooks and the file-system monitor are off for the read, as they
 * are for every git run inside a place.
 */
const WORKSPACE_HOLDS = [
  'if [ ! -d /work/repo/.git ]; then echo missing; exit 0; fi',
  'if git -C /work/repo -c core.hooksPath=/dev/null -c core.fsmonitor=false merge-base --is-ancestor "$1" HEAD 2>/dev/null; then echo holds; else echo other; fi',
].join('\n');

/**
 * Starts the container a container run's tools run in, replacing one a stopped run left. Answers its
 * id. A volume that is missing is refused before anything starts: Docker would make it, empty, and an
 * agent resuming its old conversation would find nothing of the run's work. A volume that does not
 * hold the run's clone once the container is up is refused too, and the container is removed.
 */
async function startContainer(ctx: ServerContext, repo: RepoInfo, run: Run, isolation: Extract<RunIsolation, { mode: 'container' }>): Promise<string> {
  const docker = requireDocker(ctx);
  const name = storedName(isolation);
  if (!(await volumeExists(docker, name))) throw new Error(VOLUME_GONE);
  await run_(docker, ['rm', '--force', name]);
  const identity = await identityEnv(repo.toplevel);
  const env = Object.entries({ HOME: '/tmp', ...identity }).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const id = await runOk(
    docker,
    [
      'run', '--detach', '--name', name, '--label', `sakuban.run=${run.id}`,
      ...LOCKED_DOWN, '--user', CONTAINER_USER, ...env,
      '-v', `${name}:/work`, '-w', CONTAINER_WORKSPACE,
      '--entrypoint', 'sleep', isolation.image, 'infinity',
    ],
    'Starting the run’s container'
  );
  let holds: string;
  try {
    if (!/^[0-9a-f]{40,64}$/.test(run.baseCommit ?? '')) throw new Error('the run has no base commit to check its volume against');
    holds = (await runOk(docker, ['exec', '--user', CONTAINER_USER, name, 'sh', '-c', WORKSPACE_HOLDS, 'sh', run.baseCommit!], 'Reading the run’s volume', { timeoutMs: 60_000 })).toString('utf8').trim();
  } catch (error) {
    await run_(docker, ['rm', '--force', name]);
    throw error;
  }
  if (holds === 'holds') return id.toString('utf8').trim();
  // The container is Sakuban's and goes. A volume with no clone holds none of the run's work, so it goes too,
  // and nothing of that name is left behind; one with some other clone is kept.
  await run_(docker, ['rm', '--force', name]);
  if (holds === 'missing') {
    await run_(docker, ['volume', 'rm', '--force', name]);
    throw new Error(VOLUME_EMPTY);
  }
  throw new Error(VOLUME_WRONG);
}

/** `run` without caring how it went: for removals of what may not be there. */
function run_(file: string, args: string[]): Promise<Ran> {
  return run(file, args, { timeoutMs: 60_000 }).catch(() => ({ code: 1, stdout: Buffer.alloc(0), stderr: '' }));
}

/** The last words a program said, for a message about what it could not do. */
function saidLast(ran: Ran): string {
  return ran.stderr.split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join('; ');
}

/** What docker says when the thing asked about is not there, as opposed to failing to answer. */
const NOTHING_THERE = /no such (container|volume|object)/i;

/**
 * Whether docker has the container or volume, or why it could not say. Only docker's own "no such"
 * counts as gone: a timeout, a refused socket or any other failure is unanswered, not absent.
 */
async function there(docker: string, kind: 'container' | 'volume', name: string): Promise<boolean | string> {
  const inspected = await run(docker, [kind, 'inspect', '--format', kind === 'container' ? '{{.Id}}' : '{{.Name}}', name], { timeoutMs: 30_000 });
  if (inspected.code === 0) return true;
  if (NOTHING_THERE.test(inspected.stderr)) return false;
  return `the Docker daemon did not answer (${saidLast(inspected) || `exit ${inspected.code}`})`;
}

/**
 * Stops a container and answers why it could not be confirmed gone, or null when it is gone.
 * `docker rm --force` finding no such container is as good as a removal that worked: what matters
 * is that nothing of the run is left writing into its volume.
 */
async function stopContainer(docker: string, name: string): Promise<string | null> {
  const removed = await run(docker, ['rm', '--force', name], { timeoutMs: 60_000 });
  const state = await there(docker, 'container', name);
  if (state === false) return null;
  if (typeof state === 'string') return state;
  return `the container ${name} is still there${saidLast(removed) ? `: ${saidLast(removed)}` : ''}`;
}

/** Why a container or its volume is still there, or null when neither is. */
async function remainingContainer(docker: string, name: string): Promise<string | null> {
  const container = await there(docker, 'container', name);
  if (container === true) return `the container ${name} is still there`;
  if (typeof container === 'string') return container;
  const volume = await there(docker, 'volume', name);
  if (volume === true) return `the volume ${name} is still there`;
  if (typeof volume === 'string') return volume;
  return null;
}

/** What bringing a run's work out gave: its head, whether Sakuban committed for it, and anything to say after. */
export interface PlaceCollected {
  head: string;
  committed: boolean;
  /** Something that went wrong after the work came out, for the run's log: a final stop that failed. */
  warning?: string | null;
}

/**
 * Brings a container run's work out: its container is removed first, which stops whatever the
 * agent left running there; what it left uncommitted is committed in a fresh container on the same
 * volume; and its head comes out as a bundle on standard output, to be checked and landed. Nothing
 * is committed or read until the container is confirmed gone, since it may still be writing.
 */
async function collectContainer(ctx: ServerContext, repo: RepoInfo, run: Run, isolation: Extract<RunIsolation, { mode: 'container' }>): Promise<PlaceCollected> {
  const docker = requireDocker(ctx);
  const name = storedName(isolation);
  // The volume is read next: a container that is still there may still be writing into it.
  await stopPlace(ctx, isolation);
  // Docker makes a volume named on a container's command line if it is gone, empty. Stopping the
  // container does not, so this is asked once nothing of the run is left running.
  if (!(await volumeExists(docker, name))) throw new Error(VOLUME_GONE);
  const identity = await identityEnv(repo.toplevel);
  const env = Object.entries({ HOME: '/tmp', ...identity }).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const inside = ['run', '--rm', '-i', ...LOCKED_DOWN, '--user', CONTAINER_USER, ...env, '-v', `${name}:/work`, '-w', CONTAINER_WORKSPACE];
  const said = await runOk(docker, [...inside, '--entrypoint', 'sh', isolation.image, '-c', COMMIT_INSIDE], 'Committing what the agent left', {
    input: leftoversMessage(run),
  });
  const bundle = await runOk(
    docker,
    [...inside, '--entrypoint', 'git', isolation.image, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'bundle', 'create', '-', 'HEAD'],
    'Bundling the run’s work',
    { timeoutMs: 10 * 60_000 }
  );
  const file = join(ctx.stateDir, `${run.id}.result.bundle`);
  mkdirSync(ctx.stateDir, { recursive: true });
  writeFileSync(file, bundle, { mode: 0o600 });
  try {
    const head = await landResult(repo, run, { bundle: file });
    return { head, committed: said.toString('utf8').includes('committed') };
  } finally {
    rmSync(file, { force: true });
  }
}

// ───────────────────────────── Sandboxes ─────────────────────────────

/**
 * Stops a sandbox and answers why its stop could not be confirmed, or null when it is stopped.
 * `sbx stop` says so by exiting zero; anything else is a stop the export must not trust.
 */
async function stopSandbox(sbx: string, name: string): Promise<string | null> {
  const stopped = await run(sbx, ['stop', name], { timeoutMs: 5 * 60_000 });
  return stopped.code === 0 ? null : saidLast(stopped) || `the sandbox tool exited ${stopped.code}`;
}

/** Why a sandbox is still listed, or null when the tool no longer has it. */
async function remainingSandbox(sbx: string, name: string): Promise<string | null> {
  const listed = await run(sbx, ['ls', '--json'], { timeoutMs: 60_000 });
  if (listed.code !== 0) return `the sandboxes could not be listed: ${saidLast(listed) || `exit ${listed.code}`}`;
  try {
    const rows: unknown = JSON.parse(listed.stdout.toString('utf8'));
    if (!Array.isArray(rows)) return 'the sandbox listing could not be read';
    return rows.some((row) => (row as { name?: unknown } | null)?.name === name) ? `the sandbox ${name} is still there` : null;
  } catch {
    return 'the sandbox listing could not be read';
  }
}

/**
 * The hosts of a repository's remotes, which a sandbox run may not reach, with GitHub always among them. Each
 * remote is read as git reads it: its fetch URLs and its push URLs, after `url.<base>.insteadOf` and
 * `pushInsteadOf` have rewritten them. A URL whose host cannot be read is not skipped: the sandbox is not made,
 * and the reason names the remote but never its URL, since a URL may carry a password.
 */
export async function remoteHosts(repoTop: string): Promise<string[]> {
  const names = (await gitOk(repoTop, ['remote'])).split('\n').map((name) => name.trim()).filter(Boolean);
  const hosts = new Set<string>(['github.com']);
  for (const name of names) {
    for (const pushing of [false, true]) {
      for (const url of await remoteUrls(repoTop, name, pushing)) {
        let host: string | null;
        try {
          host = hostOf(url);
        } catch (error) {
          const which = pushing ? 'push' : 'fetch';
          throw new Error(
            `The sandbox is not made: a ${which} URL of remote "${name}" cannot be checked (${(error as Error).message}), so its host could not be blocked`
          );
        }
        if (host) hosts.add(host);
      }
    }
  }
  return [...hosts].sort();
}

/** The URLs git uses for a remote, with its rewrites applied: fetch URLs, or push URLs when `pushing`. */
async function remoteUrls(repoTop: string, name: string, pushing: boolean): Promise<string[]> {
  const ran = await git(repoTop, ['remote', 'get-url', ...(pushing ? ['--push'] : []), '--all', name]);
  if (ran.code !== 0) {
    throw new Error(`The sandbox is not made: remote "${name}" cannot be read (${ran.stderr.trim() || `exit ${ran.code}`})`);
  }
  return ran.stdout.split('\n').filter(Boolean);
}

/** `scheme://` followed by an authority, as in `https://host/…` or `ssh://user@host:port/…`. */
const WITH_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
/** `[user@]host:path`, the scp-like form git reads for ssh; the host may be a bracketed IPv6 address. */
const SCP_LIKE = /^(?:[^@/]*@)?(\[[^\]]*\]|[^/:]*):/;
/**
 * A drive letter, as in `C:\repo`, which is a local path on Windows only. On other systems git reads `g:/repo` as
 * scp-style ssh to the host `g`, so it has to be a host there.
 */
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * The host a git remote URL names: `https://host/…`, `ssh://user@host:port/…`, `user@host:path` or `[v6]`, in
 * lower case. Null for a local path or a `file://` URL, which no network rule is needed for.
 *
 * Throws for a URL that reaches the network but whose host cannot be named exactly: a transport helper, a
 * percent-escape or other character in the name, or a number a resolver might read as an address. The error says
 * why, and never echoes the URL. `platform` is the system the URLs are read on, which only decides drive letters.
 */
export function hostOf(url: string, platform: NodeJS.Platform = process.platform): string | null {
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(url)) throw new Error('it uses a transport helper');
  const scheme = WITH_SCHEME.exec(url);
  if (scheme) {
    if (scheme[1].toLowerCase() === 'file') return null;
    const authority = url.slice(scheme[0].length).split(/[/?#]/, 1)[0];
    return authorityHost(authority.slice(authority.lastIndexOf('@') + 1));
  }
  if (platform === 'win32' && WINDOWS_DRIVE.test(url)) return null;
  const scp = SCP_LIKE.exec(url);
  if (!scp) return null;
  return authorityHost(scp[1]);
}

/** The host in an authority, `host`, `host:port` or `[v6]:port`, checked to be a name or address a rule can match. */
function authorityHost(authority: string): string {
  const bracketed = /^\[([^\]]*)\](?::\d*)?$/.exec(authority);
  if (bracketed) {
    if (!bracketed[1].includes(':') || !/^[0-9a-f:.]+$/i.test(bracketed[1])) throw new Error('its IPv6 address cannot be read');
    return bracketed[1].toLowerCase();
  }
  const plain = /^([^:]*)(?::\d*)?$/.exec(authority);
  if (!plain) throw new Error('its host and port cannot be told apart');
  const host = plain[1].toLowerCase();
  if (!/[a-z0-9]/.test(host)) throw new Error('it names no host');
  if (!/^[a-z0-9._-]+$/.test(host)) throw new Error('its host name has characters that cannot be checked');
  // inet_aton reads `2130706433` or `0x7f.1` as an address, so a rule on the name would not match what it reaches.
  const lastLabel = host.replace(/\.$/, '').split('.').pop() ?? '';
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(lastLabel) && !IPV4.test(host)) {
    throw new Error('its host is a number that a resolver may read as an address');
  }
  return host;
}

/**
 * The sbx network rules that deny a host. A DNS name is denied exactly and with its subdomains, since sbx's
 * `*.name` and `name` do not cover each other. A single-label name is denied exactly only. An IP address is
 * denied as a one-address range, in the CIDR form sbx takes for both IPv4 and IPv6.
 */
export function denyRules(host: string): string[] {
  if (host.includes(':')) return [`${host}/128`];
  if (IPV4.test(host)) return [`${host}/32`];
  const bare = host.replace(/\.$/, '');
  const names = [...new Set([host, bare])];
  return bare.includes('.') ? names.flatMap((name) => [name, `**.${name}`]) : names;
}

/** The folder a sandbox run's branch is copied to, alone, for its sandbox to be made from. */
export function stagingFolder(ctx: ServerContext, name: string): string {
  return join(ctx.stateDir, `${name}.stage`);
}

/**
 * Makes a sandbox run's sandbox from a copy of its branch alone, so nothing else of the author's
 * repository, and no file git does not track, is inside. The repository's remotes are blocked for
 * it, and it gets no shared skills and no MCP servers. It is left running, for the agent.
 */
async function makeSandboxPlace(ctx: ServerContext, repo: RepoInfo, run: Run, agentProgram: string, say: (text: string) => void): Promise<RunIsolation> {
  const sbx = requireSbx(ctx);
  const name = placeName(run.id);
  const stage = stagingFolder(ctx, name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  await gitOk(stage, ['init', '--quiet', `--initial-branch=${run.branch!}`]);
  await gitOk(stage, ['-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet', '--no-tags', repo.toplevel, `refs/heads/${run.branch!}`]);
  // The staging copy is checked out with the author's global filter drivers off too, the same as a worktree.
  const guards = await checkoutGuards(stage);
  await gitOk(stage, ['-c', 'core.hooksPath=/dev/null', ...guards, 'reset', '--hard', '--quiet', 'FETCH_HEAD']);
  const deny = (await remoteHosts(repo.toplevel)).flatMap((host) => denyRules(host).flatMap((rule) => ['--deny-network', rule]));
  const size = [
    ...(ctx.user.sandbox.memory ? ['--memory', ctx.user.sandbox.memory] : []),
    ...(ctx.user.sandbox.cpus ? ['--cpus', String(ctx.user.sandbox.cpus)] : []),
  ];
  say(`Making the sandbox ${name} from a copy of ${run.branch}`);
  await runOk(
    sbx,
    ['create', '--no-input', '--no-progress', '--name', name, '--clone', '--skills', 'off', '--static-mcp', 'none', ...size, ...deny, agentProgram, stage],
    'Making the sandbox',
    { timeoutMs: 15 * 60_000 }
  );
  return { mode: 'sandbox', sandbox: name };
}

/**
 * Keeps a sandbox running with no session attached: started any other way, it stops itself soon
 * after the last session ends, and an agent whose session was lost would be stopped with it.
 */
async function startSandbox(ctx: ServerContext, isolation: Extract<RunIsolation, { mode: 'sandbox' }>): Promise<void> {
  await runOk(requireSbx(ctx), ['run', '--detach', '--no-progress', '--name', storedName(isolation)], 'Starting the sandbox', { timeoutMs: 5 * 60_000 });
}

/**
 * Brings a sandbox run's work out. The sandbox is stopped first, which ends whatever the agent left
 * running, then started again to commit what it left and to be fetched from: through its staging
 * copy, which only Sakuban writes in, into the author's repository. It is stopped again after,
 * and kept, so the run can be continued.
 */
async function collectSandbox(ctx: ServerContext, repo: RepoInfo, run: Run, isolation: Extract<RunIsolation, { mode: 'sandbox' }>): Promise<PlaceCollected> {
  const sbx = requireSbx(ctx);
  const name = storedName(isolation);
  // It is stopped first, so nothing the agent left is still writing when its work is read.
  await stopPlace(ctx, isolation);
  await startSandbox(ctx, isolation);
  let collected: { head: string; committed: boolean } | null = null;
  let failed: unknown = null;
  try {
    const identity = await identityEnv(repo.toplevel);
    const env = Object.entries(identity).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    const said = await runOk(sbx, ['exec', '-i', ...env, name, '--', 'sh', '-c', COMMIT_INSIDE], 'Committing what the agent left', {
      input: leftoversMessage(run),
    });
    const stage = stagingFolder(ctx, name);
    const result = 'refs/sakuban/result';
    await gitOk(stage, ['-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', `sandbox-${name}`, `+HEAD:${result}`]);
    const head = await landResult(repo, run, { repo: stage, ref: result });
    collected = { head, committed: said.toString('utf8').includes('committed') };
  } catch (error) {
    failed = error;
  }
  // The final stop runs either way: its failure never fails the run, but it is always said, since
  // the sandbox may still be running what the agent left.
  const remaining = await stopSandbox(sbx, name).catch((error: unknown) => (error as Error).message);
  if (failed !== null || collected === null) {
    const said = failed instanceof Error ? failed.message : String(failed);
    throw new Error(remaining === null ? said : `${said}; the sandbox could not be stopped after that: ${remaining}`);
  }
  return { ...collected, warning: remaining === null ? null : `The sandbox could not be stopped after its work was read: ${remaining}` };
}

// ───────────────────────────── What the engine uses ─────────────────────────────

/** Makes an isolated run's place, from its branch. `say` writes to the run's log. */
export function makePlace(
  ctx: ServerContext,
  repo: RepoInfo,
  run: Run,
  mode: Exclude<IsolationMode, 'off'>,
  agentProgram: string,
  say: (text: string) => void
): Promise<RunIsolation> {
  forgetIsolationReadiness();
  return mode === 'container' ? makeContainerPlace(ctx, repo, run, say) : makeSandboxPlace(ctx, repo, run, agentProgram, say);
}

/** What an isolated run's launch needs: where the agent starts, what it is told, and what wraps it. */
export interface PlaceLaunch {
  isolation: LaunchIsolation;
  /** The folder the agent's process starts in. */
  cwd: string;
  /** Environment added to the agent's. */
  env: Record<string, string>;
  /** The command line, given the agent's own: what to run instead. */
  wrap(argv: string[]): string[];
  /** Where the work happens, for the run's log. */
  where: string;
}

/**
 * Readies an isolated run's place for its agent and says how to start it. A container run's agent
 * stays on the machine, in an empty folder of its own, and is given the extension and the
 * container; a sandbox run's command line runs inside its sandbox.
 */
export async function preparePlace(
  ctx: ServerContext,
  repo: RepoInfo,
  run: Run,
  isolation: RunIsolation,
  executable: string,
  /** Where the workspace sits inside its repository: the agent works in that folder of the clone. */
  prefix: string
): Promise<PlaceLaunch> {
  const sub = prefix.replace(/\/+$/, '');
  if (isolation.mode === 'container') {
    const container = await startContainer(ctx, repo, run, isolation);
    const cwd = join(ctx.stateDir, `${storedName(isolation)}.pi`);
    const sessionDir = join(ctx.stateDir, 'pi-sessions');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    return {
      isolation: { mode: 'container', extensionFile: piExtensionFile(ctx), sessionDir },
      cwd,
      env: { SAKUBAN_TOOLS_CONTAINER: container, SAKUBAN_DOCKER: requireDocker(ctx), SAKUBAN_TOOLS_WORKSPACE: sub ? posix.join(CONTAINER_WORKSPACE, sub) : CONTAINER_WORKSPACE },
      wrap: (argv) => [executable, ...argv.slice(1)],
      where: `with its tools in the container ${storedName(isolation)}`,
    };
  }
  const sbx = requireSbx(ctx);
  await startSandbox(ctx, isolation);
  mkdirSync(ctx.stateDir, { recursive: true });
  const name = storedName(isolation);
  return {
    isolation: { mode: 'sandbox' },
    cwd: ctx.stateDir,
    env: {},
    // Inside, the agent's program is its own plain name, started in the workspace's folder of the clone.
    wrap: (argv) => (sub ? [sbx, 'exec', '-i', name, '--', 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(stagingFolder(ctx, name), sub), ...argv] : [sbx, 'exec', '-i', name, '--', ...argv]),
    where: `in the sandbox ${name}`,
  };
}

/** Brings an isolated run's work out and onto its branch. Answers the new head, whether Sakuban committed anything, and what to say after. */
export function collectPlace(ctx: ServerContext, repo: RepoInfo, run: Run, isolation: RunIsolation): Promise<PlaceCollected> {
  return isolation.mode === 'container' ? collectContainer(ctx, repo, run, isolation) : collectSandbox(ctx, repo, run, isolation);
}

/** Whether an isolated run's place is still there, so the run can be continued. */
export async function placeExists(ctx: ServerContext, isolation: RunIsolation): Promise<boolean> {
  const name = storedName(isolation);
  if (isolation.mode === 'container') {
    const docker = dockerProgram(ctx);
    return docker !== null && (await run_(docker, ['volume', 'inspect', name])).code === 0;
  }
  const sbx = sbxProgram(ctx);
  if (!sbx) return false;
  const listed = await run_(sbx, ['ls', '--json']);
  if (listed.code !== 0) return false;
  try {
    const rows = JSON.parse(listed.stdout.toString('utf8')) as Array<{ name?: unknown }>;
    return Array.isArray(rows) && rows.some((row) => row?.name === name);
  } catch {
    return false;
  }
}

/**
 * Removes an isolated run's place: the container and its volume, or the sandbox and its staging
 * copy. Throws when something is confirmed to remain, or could not be checked, so whoever keeps the
 * run's record can try again instead of forgetting a place that is still there. Nothing there is not
 * a failure.
 */
export async function removePlace(ctx: ServerContext, isolation: RunIsolation): Promise<void> {
  const name = storedName(isolation);
  if (isolation.mode === 'container') {
    const docker = dockerProgram(ctx);
    // Without the program the place cannot be reached, so it cannot be confirmed gone either: a
    // record that is dropped now would be the last pointer to a volume that may still be there.
    if (!docker) {
      throw new Error('Docker is not available, so the run’s container and volume could not be removed. Start Docker and try again.');
    }
    await run_(docker, ['rm', '--force', name]);
    await run_(docker, ['volume', 'rm', '--force', name]);
    rmSync(join(ctx.stateDir, `${name}.pi`), { recursive: true, force: true });
    const remaining = await remainingContainer(docker, name);
    if (remaining !== null) throw new Error(`The run’s container could not be removed: ${remaining}`);
    return;
  }
  const sbx = sbxProgram(ctx);
  if (!sbx) {
    throw new Error('The sandbox tool is not available, so the run’s sandbox could not be removed. Install it, then try again.');
  }
  await run_(sbx, ['rm', '--force', name]);
  const remaining = await remainingSandbox(sbx, name);
  if (remaining !== null) throw new Error(`The run’s sandbox could not be removed: ${remaining}`);
  // The staging copy is Sakuban's own, and is how a sandbox's work is fetched: it goes only once
  // the sandbox is confirmed gone, never while the sandbox is still the only place holding the work.
  rmSync(stagingFolder(ctx, name), { recursive: true, force: true });
}

/**
 * Stops whatever an isolated run's agent left running in its place, without bringing anything out.
 * Throws when the stop cannot be confirmed, so a caller that is about to leave the place behind can
 * say so.
 */
export async function stopPlace(ctx: ServerContext, isolation: RunIsolation): Promise<void> {
  const name = storedName(isolation);
  if (isolation.mode === 'container') {
    const docker = dockerProgram(ctx);
    if (!docker) return;
    const remaining = await stopContainer(docker, name);
    if (remaining !== null) throw new Error(`The run’s container could not be stopped: ${remaining}`);
    return;
  }
  const sbx = sbxProgram(ctx);
  if (!sbx) return;
  const remaining = await stopSandbox(sbx, name);
  if (remaining !== null) throw new Error(`The run’s sandbox could not be stopped: ${remaining}`);
}
