import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { IsolationMode, Run, RunIsolation } from '../../src/core/types.ts';
import type { LaunchIsolation } from '../agents.ts';
import type { ServerContext } from '../context.ts';
import { git, gitOk, userIdentity, withRepoLock, type RepoPaths } from '../git.ts';
import { dockerProgram, forgetIsolationReadiness, sbxProgram } from '../isolation.ts';

const CONTAINER_WORKSPACE = '/work/repo';
const CONTAINER_USER = '1000:1000';
const LOCKED_DOWN = ['--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];

const PLACE_NAME_RE = /^sakuban-\d{8}-\d{9}-[0-9a-z]{6}$/;

export function placeName(runId: string): string {
  const name = `sakuban-${runId}`;
  if (!PLACE_NAME_RE.test(name)) throw new Error(`Not a run id: ${runId}`);
  return name;
}

function storedName(isolation: RunIsolation): string {
  const name = isolation.mode === 'container' ? isolation.volume : isolation.sandbox;
  if (!PLACE_NAME_RE.test(name)) throw new Error(`The run record names an unexpected ${isolation.mode}: ${name}`);
  return name;
}

interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function toolEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'];
  const env: NodeJS.ProcessEnv = {};
  for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

function run(file: string, args: string[], options: { input?: string; timeoutMs?: number } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { env: toolEnv(), encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, timeout: options.timeoutMs ?? 120_000 },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string' && !('killed' in error && error.killed)) {
          reject(error);
          return;
        }
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
        resolve({ code, stdout: stdout as Buffer, stderr: (stderr as Buffer).toString('utf8') });
      }
    );
    child.stdin?.end(options.input ?? '');
  });
}

async function runOk(file: string, args: string[], what: string, options: { input?: string; timeoutMs?: number } = {}): Promise<Buffer> {
  const ran = await run(file, args, options);
  checkExit(ran, what);
  return ran.stdout;
}

function checkExit(ran: Pick<Ran, 'code' | 'stderr'>, what: string): void {
  if (ran.code !== 0) {
    const said = ran.stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join('; ');
    throw new Error(`${what} failed${said ? `: ${said}` : ` (exit ${ran.code})`}`);
  }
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

async function identityEnv(repoTop: string): Promise<Record<string, string>> {
  const identity = await userIdentity(repoTop);
  const who = identity.name?.trim() || 'Sakuban';
  const where = identity.email?.trim() || 'sakuban@localhost';
  return { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: where, GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: where };
}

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

const COMMIT_INSIDE = [
  'set -e',
  'G="git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c commit.gpgsign=false"',
  'rm -f "$($G rev-parse --git-path index.lock)"',
  '$G add -A',
  'if ! $G diff --cached --quiet; then $G commit --no-verify -q -F - && echo committed; fi',
].join('\n');

const FILTER_SETTING = /^filter\.(.+)\.(?:smudge|clean|process|required)$/s;

export async function checkoutGuards(cwd: string): Promise<string[]> {
  const listed = await git(cwd, ['config', '--includes', '-z', '--get-regexp', '^filter\\..*\\.(smudge|clean|process|required)$']);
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

export async function landResult(repo: RepoPaths, run: Run, from: { bundle: string } | { repo: string; ref: string }): Promise<string> {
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

declare const SAKUBAN_PI_EXTENSION: string | undefined;

function piExtensionFile(ctx: ServerContext): string {
  const source =
    typeof SAKUBAN_PI_EXTENSION === 'string'
      ? SAKUBAN_PI_EXTENSION
      : readFileSync(join(import.meta.dirname, '..', 'agents', 'pi-container-tools.ts'), 'utf8');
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

async function ensureImage(docker: string, image: string, say: (text: string) => void): Promise<void> {
  if ((await run(docker, ['image', 'inspect', '--format', '{{.Id}}', image], { timeoutMs: 30_000 })).code === 0) return;
  say(`Pulling the image ${image} for the run's container; this happens once`);
  await runOk(docker, ['pull', '--quiet', image], `Pulling ${image}`, { timeoutMs: 30 * 60_000 });
}

async function makeContainerPlace(ctx: ServerContext, repo: RepoPaths, record: Run, say: (text: string) => void): Promise<RunIsolation> {
  const docker = requireDocker(ctx);
  const image = ctx.user.container.image;
  const volume = placeName(record.id);
  await ensureImage(docker, image, say);
  await withBundle(ctx, async (file) => {
    const created = await run('git', ['-C', repo.toplevel, 'bundle', 'create', file, `refs/heads/${record.branch!}`], { timeoutMs: 10 * 60_000 });
    if (created.code !== 0) throw new Error(`git bundle failed: ${created.stderr.trim()}`);
    await runOk(docker, ['volume', 'create', '--label', `sakuban.run=${record.id}`, volume], 'Making the volume');
    await runOk(docker, ['run', '--rm', '--network', 'none', '-v', `${volume}:/work`, '--entrypoint', 'chown', image, CONTAINER_USER, '/work'], 'Preparing the volume');
    const seed = 'set -e; cat > /tmp/base.bundle; git clone -q --branch "$1" /tmp/base.bundle /work/repo; git -C /work/repo remote remove origin';
    await transferBundle(
      docker,
      ['run', '--rm', '-i', ...LOCKED_DOWN, '--user', CONTAINER_USER, '-e', 'HOME=/tmp', '-v', `${volume}:/work`, '--entrypoint', 'sh', image, '-c', seed, 'sh', record.branch!],
      'Cloning the run’s branch into its volume',
      file,
      'input'
    );
  });
  say(`Made the volume ${volume} with a clone of ${record.branch}; its tools will run in ${image}, with no network`);
  return { mode: 'container', volume, image };
}

async function withBundle<T>(ctx: ServerContext, use: (file: string) => Promise<T>): Promise<T> {
  mkdirSync(ctx.stateDir, { recursive: true });
  const dir = mkdtempSync(join(ctx.stateDir, 'bundle-'));
  try {
    return await use(join(dir, 'run.bundle'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function transferBundle(docker: string, args: string[], what: string, file: string, direction: 'input' | 'output'): Promise<void> {
  const input = direction === 'input';
  const fd = openSync(file, input ? 'r' : 'wx', 0o600);
  try {
    const result = await new Promise<Pick<Ran, 'code' | 'stderr'>>((resolve, reject) => {
      const child = spawn(docker, args, {
        env: toolEnv(),
        timeout: 10 * 60_000,
        stdio: input ? [fd, 'pipe', 'pipe'] : ['ignore', fd, 'pipe'],
      });
      let stderr = '';
      child.stdout?.resume();
      child.stderr!.setEncoding('utf8').on('data', (text: string) => {
        stderr = (stderr + text).slice(-65536);
      });
      child.once('error', reject);
      child.once('close', (code) => resolve({ code: child.killed ? 1 : code ?? 1, stderr }));
    });
    checkExit(result, what);
  } finally {
    closeSync(fd);
  }
}

const VOLUME_GONE = 'the run’s volume has been removed';
const VOLUME_EMPTY = 'the run’s volume is empty, so it does not hold the run’s work';
const VOLUME_WRONG = 'the run’s volume does not hold the run’s work';

async function volumeExists(docker: string, name: string): Promise<boolean> {
  const ran = await run(docker, ['volume', 'inspect', name], { timeoutMs: 60_000 });
  if (ran.code === 0) return true;
  if (/no such volume/i.test(ran.stderr)) return false;
  throw new Error(`checking the run’s volume failed: ${ran.stderr.trim() || `exit ${ran.code}`}`);
}

const WORKSPACE_HOLDS = [
  'if [ ! -d /work/repo/.git ]; then echo missing; exit 0; fi',
  'if git -C /work/repo -c core.hooksPath=/dev/null -c core.fsmonitor=false merge-base --is-ancestor "$1" HEAD 2>/dev/null; then echo holds; else echo other; fi',
].join('\n');

async function startContainer(ctx: ServerContext, repo: RepoPaths, run: Run, isolation: Extract<RunIsolation, { mode: 'container' }>): Promise<string> {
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
  await run_(docker, ['rm', '--force', name]);
  if (holds === 'missing') {
    await run_(docker, ['volume', 'rm', '--force', name]);
    throw new Error(VOLUME_EMPTY);
  }
  throw new Error(VOLUME_WRONG);
}

function run_(file: string, args: string[]): Promise<Ran> {
  return run(file, args, { timeoutMs: 60_000 }).catch(() => ({ code: 1, stdout: Buffer.alloc(0), stderr: '' }));
}

function saidLast(ran: Ran): string {
  return ran.stderr.split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join('; ');
}

const NOTHING_THERE = /no such (container|volume|object)/i;

async function there(docker: string, kind: 'container' | 'volume', name: string): Promise<boolean | string> {
  const inspected = await run(docker, [kind, 'inspect', '--format', kind === 'container' ? '{{.Id}}' : '{{.Name}}', name], { timeoutMs: 30_000 });
  if (inspected.code === 0) return true;
  if (NOTHING_THERE.test(inspected.stderr)) return false;
  return `the Docker daemon did not answer (${saidLast(inspected) || `exit ${inspected.code}`})`;
}

async function stopContainer(docker: string, name: string): Promise<string | null> {
  const removed = await run(docker, ['rm', '--force', name], { timeoutMs: 60_000 });
  const state = await there(docker, 'container', name);
  if (state === false) return null;
  if (typeof state === 'string') return state;
  return `the container ${name} is still there${saidLast(removed) ? `: ${saidLast(removed)}` : ''}`;
}

async function remainingContainer(docker: string, name: string): Promise<string | null> {
  const container = await there(docker, 'container', name);
  if (container === true) return `the container ${name} is still there`;
  if (typeof container === 'string') return container;
  const volume = await there(docker, 'volume', name);
  if (volume === true) return `the volume ${name} is still there`;
  if (typeof volume === 'string') return volume;
  return null;
}

export interface PlaceCollected {
  head: string;
  committed: boolean;
  warning?: string | null;
}

async function collectContainer(ctx: ServerContext, repo: RepoPaths, run: Run, isolation: Extract<RunIsolation, { mode: 'container' }>): Promise<PlaceCollected> {
  const docker = requireDocker(ctx);
  const name = storedName(isolation);
  await stopPlace(ctx, isolation);
  if (!(await volumeExists(docker, name))) throw new Error(VOLUME_GONE);
  const identity = await identityEnv(repo.toplevel);
  const env = Object.entries({ HOME: '/tmp', ...identity }).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const inside = ['run', '--rm', '-i', ...LOCKED_DOWN, '--user', CONTAINER_USER, ...env, '-v', `${name}:/work`, '-w', CONTAINER_WORKSPACE];
  const said = await runOk(docker, [...inside, '--entrypoint', 'sh', isolation.image, '-c', COMMIT_INSIDE], 'Committing what the agent left', {
    input: leftoversMessage(run),
  });
  return withBundle(ctx, async (file) => {
    await transferBundle(
      docker,
      [...inside, '--entrypoint', 'git', isolation.image, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'bundle', 'create', '-', 'HEAD'],
      'Bundling the run’s work',
      file,
      'output'
    );
    const head = await landResult(repo, run, { bundle: file });
    return { head, committed: said.toString('utf8').includes('committed') };
  });
}

async function stopSandbox(sbx: string, name: string): Promise<string | null> {
  const stopped = await run(sbx, ['stop', name], { timeoutMs: 5 * 60_000 });
  return stopped.code === 0 ? null : saidLast(stopped) || `the sandbox tool exited ${stopped.code}`;
}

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

async function remoteUrls(repoTop: string, name: string, pushing: boolean): Promise<string[]> {
  const ran = await git(repoTop, ['remote', 'get-url', ...(pushing ? ['--push'] : []), '--all', name]);
  if (ran.code !== 0) {
    throw new Error(`The sandbox is not made: remote "${name}" cannot be read (${ran.stderr.trim() || `exit ${ran.code}`})`);
  }
  return ran.stdout.split('\n').filter(Boolean);
}

const WITH_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
const SCP_LIKE = /^(?:[^@/]*@)?(\[[^\]]*\]|[^/:]*):/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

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
  const lastLabel = host.replace(/\.$/, '').split('.').pop() ?? '';
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(lastLabel) && !IPV4.test(host)) {
    throw new Error('its host is a number that a resolver may read as an address');
  }
  return host;
}

export function denyRules(host: string): string[] {
  if (host.includes(':')) return [`${host}/128`];
  if (IPV4.test(host)) return [`${host}/32`];
  const bare = host.replace(/\.$/, '');
  const names = [...new Set([host, bare])];
  return bare.includes('.') ? names.flatMap((name) => [name, `**.${name}`]) : names;
}

function stagingFolder(ctx: ServerContext, name: string): string {
  return join(ctx.stateDir, `${name}.stage`);
}

async function makeSandboxPlace(ctx: ServerContext, repo: RepoPaths, run: Run, agentProgram: string, say: (text: string) => void): Promise<RunIsolation> {
  const sbx = requireSbx(ctx);
  const name = placeName(run.id);
  const stage = stagingFolder(ctx, name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  await gitOk(stage, ['init', '--quiet', `--initial-branch=${run.branch!}`]);
  await gitOk(stage, ['-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet', '--no-tags', repo.toplevel, `refs/heads/${run.branch!}`]);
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

async function startSandbox(ctx: ServerContext, isolation: Extract<RunIsolation, { mode: 'sandbox' }>): Promise<void> {
  await runOk(requireSbx(ctx), ['run', '--detach', '--no-progress', '--name', storedName(isolation)], 'Starting the sandbox', { timeoutMs: 5 * 60_000 });
}

async function collectSandbox(ctx: ServerContext, repo: RepoPaths, run: Run, isolation: Extract<RunIsolation, { mode: 'sandbox' }>): Promise<PlaceCollected> {
  const sbx = requireSbx(ctx);
  const name = storedName(isolation);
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
  const remaining = await stopSandbox(sbx, name).catch((error: unknown) => (error as Error).message);
  if (failed !== null || collected === null) {
    const said = failed instanceof Error ? failed.message : String(failed);
    throw new Error(remaining === null ? said : `${said}; the sandbox could not be stopped after that: ${remaining}`);
  }
  return { ...collected, warning: remaining === null ? null : `The sandbox could not be stopped after its work was read: ${remaining}` };
}

export function makePlace(
  ctx: ServerContext,
  repo: RepoPaths,
  run: Run,
  mode: Exclude<IsolationMode, 'off'>,
  agentProgram: string,
  say: (text: string) => void
): Promise<RunIsolation> {
  forgetIsolationReadiness();
  return mode === 'container' ? makeContainerPlace(ctx, repo, run, say) : makeSandboxPlace(ctx, repo, run, agentProgram, say);
}

export interface PlaceLaunch {
  isolation: LaunchIsolation;
  cwd: string;
  env: Record<string, string>;
  wrap(argv: string[]): string[];
  where: string;
}

export async function preparePlace(
  ctx: ServerContext,
  repo: RepoPaths,
  run: Run,
  isolation: RunIsolation,
  executable: string,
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
    wrap: (argv) => (sub ? [sbx, 'exec', '-i', name, '--', 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(stagingFolder(ctx, name), sub), ...argv] : [sbx, 'exec', '-i', name, '--', ...argv]),
    where: `in the sandbox ${name}`,
  };
}

export function collectPlace(ctx: ServerContext, repo: RepoPaths, run: Run, isolation: RunIsolation): Promise<PlaceCollected> {
  return isolation.mode === 'container' ? collectContainer(ctx, repo, run, isolation) : collectSandbox(ctx, repo, run, isolation);
}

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

export async function removePlace(ctx: ServerContext, isolation: RunIsolation): Promise<void> {
  const name = storedName(isolation);
  if (isolation.mode === 'container') {
    const docker = dockerProgram(ctx);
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
  rmSync(stagingFolder(ctx, name), { recursive: true, force: true });
}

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
