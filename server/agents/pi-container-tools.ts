/**
 * Pi extension: Pi's read, write, edit and bash tools run inside a Docker container, not on the host.
 *
 * Sakuban starts Pi with `pi -e <this file> --tools read,bash,edit,write` and the SAKUBAN_* variables read
 * below. Pi keeps its own sign-in and model calls on the host; only the four tools' operations go to the
 * container. Nothing here reads, writes or runs anything on the host: every path is mapped into the container
 * before Pi sees it, and a docker failure is an error for the tool, never a fallback to the host.
 *
 * Pi loads this file and provides `@earendil-works/pi-coding-agent`, so it imports nothing else but Node
 * built-ins.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  type BashOperations,
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type EditOperations,
  type ExtensionAPI,
  type ReadOperations,
  type WriteOperations,
} from '@earendil-works/pi-coding-agent';

export interface ContainerToolsConfig {
  /** The container as Sakuban named it. It is checked once; later calls use the id that check found. */
  container: string;
  /** The folder inside the container where the tools start. */
  workspace: string;
  /** The docker program. Absolute, so the program that runs is the one Sakuban chose. */
  docker: string;
}

const DEFAULT_WORKSPACE = '/work/repo';
// Docker's rule for container names, with a leading dash refused: docker would read such a name as a flag.
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * Reads Sakuban's settings. Throws when no container is named, so Pi fails to load instead of running its
 * tools on the host. Pi calls this when it loads the extension, before any session starts.
 */
export function readConfig(env: NodeJS.ProcessEnv): ContainerToolsConfig {
  const container = (env.SAKUBAN_TOOLS_CONTAINER ?? '').trim();
  if (!container) {
    throw new Error('SAKUBAN_TOOLS_CONTAINER is not set: the tools run only in a named container, never on the host');
  }
  if (!CONTAINER_NAME.test(container)) {
    throw new Error(`SAKUBAN_TOOLS_CONTAINER is not a container name: ${JSON.stringify(container)}`);
  }
  const rawWorkspace = env.SAKUBAN_TOOLS_WORKSPACE || DEFAULT_WORKSPACE;
  if (!path.posix.isAbsolute(rawWorkspace)) {
    throw new Error(`SAKUBAN_TOOLS_WORKSPACE must be an absolute path inside the container: ${rawWorkspace}`);
  }
  const docker = env.SAKUBAN_DOCKER ?? '';
  if (!path.isAbsolute(docker)) {
    throw new Error(`SAKUBAN_DOCKER must be the absolute path of the docker program, got ${JSON.stringify(docker)}`);
  }
  return { container, workspace: path.posix.resolve(rawWorkspace), docker };
}

/**
 * Windows drive paths (C:\proj) and UNC paths follow Windows rules; any other host path follows POSIX rules.
 * Chosen from the path itself, so a test can exercise either rule on any machine.
 */
function hostPathRules(localCwd: string): typeof path.posix {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(localCwd) ? path.win32 : path.posix;
}

/**
 * The container path for a path Pi or the model gave. A path inside Pi's folder on the host is rebased onto
 * the workspace; a relative path starts in the workspace; any other absolute path is used as it stands, inside
 * the container. `..` is resolved before deciding, so a path that climbs out of Pi's folder is never rebased
 * into the workspace by accident. This is string work only: nothing is looked up on the host.
 */
export function guestPath(input: string, localCwd: string, workspace: string): string {
  const text = input.startsWith('@') ? input.slice(1) : input;
  if (text.trim() === '') return workspace;
  const rules = hostPathRules(localCwd);
  if (!rules.isAbsolute(text)) {
    // Relative paths start where the tools start: the workspace. Pi's folder on the host is never the base.
    return path.posix.resolve(workspace, rules === path.win32 ? text.replace(/\\/g, '/') : text);
  }
  const target = rules.normalize(text);
  const relative = rules.relative(rules.normalize(localCwd), target);
  if (relative === '') return workspace;
  const inside = !rules.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${rules.sep}`);
  if (inside) return path.posix.join(workspace, relative.split(rules.sep).join('/'));
  // Outside Pi's folder: the same path, inside the container. A drive letter becomes a directory name.
  return path.posix.resolve('/', target.split(rules.sep).join('/'));
}

/** The life of one bash command. Explicit named states, because a timeout and an abort must not both claim the result. */
export type StopReason = 'aborted' | 'timed-out';

export type BashLife =
  | { phase: 'starting' }
  | { phase: 'running' }
  | { phase: 'stopping'; reason: StopReason }
  | { phase: 'ended' };

export type BashLifeEvent = { type: 'SPAWNED' } | { type: 'STOP'; reason: StopReason } | { type: 'EXITED' };

/**
 * The transitions of one bash command. Pi does not ship XState, so this is a plain value with named events
 * rather than a statechart. Stopping is decided once: only a starting or running command accepts a stop, so
 * the first reason is the one reported, and nothing changes after the command has ended.
 */
export function nextBashLife(life: BashLife, event: BashLifeEvent): BashLife {
  switch (event.type) {
    case 'SPAWNED':
      return life.phase === 'starting' ? { phase: 'running' } : life;
    case 'STOP':
      return life.phase === 'starting' || life.phase === 'running' ? { phase: 'stopping', reason: event.reason } : life;
    case 'EXITED':
      return { phase: 'ended' };
  }
}

/** A failure of the docker client itself: the container is missing, docker is absent, the daemon is down. */
export class DockerError extends Error {}

interface Exchange {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

interface Started {
  child: ChildProcess;
  exchange: Promise<Exchange>;
}

interface StartOptions {
  input?: string;
  /** Keep standard output in the exchange. */
  collect?: boolean;
  /** Receives standard output as it arrives; nothing is kept then. */
  onStdout?: (chunk: Buffer) => void;
  /** Called synchronously once the docker client has started, so a command's life can be observed from the start. */
  onSpawn?: () => void;
  cwd?: string;
}

// Messages the docker client prints itself. The bash command's stderr is merged into its stdout, so the
// stderr of the docker client is docker's own; the file commands' errors come from cat, test and sh.
const DOCKER_MESSAGE =
  /^(?:docker: |Error response from daemon|Error: No such (?:container|object)|Cannot connect to the Docker daemon)/m;
const STDERR_LIMIT = 64 * 1024;

/**
 * The docker client's environment: where to find programs and its own settings, and which Docker it
 * talks to, so it reaches the same Docker that Sakuban made the container in. Nothing else from the
 * host session reaches docker.
 */
const CLIENT_VARIABLES = ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'] as const;

function clientEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CLIENT_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function startDocker(config: ContainerToolsConfig, args: string[], options: StartOptions = {}): Started {
  const child = spawn(config.docker, args, { env: clientEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  if (child.pid !== undefined) options.onSpawn?.();
  const exchange = new Promise<Exchange>((resolve, reject) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let errBytes = 0;
    if (options.onStdout) child.stdout.on('data', options.onStdout);
    else if (options.collect) child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      if (errBytes < STDERR_LIMIT) {
        err.push(chunk);
        errBytes += chunk.length;
      }
    });
    child.once('error', (error) => {
      reject(new DockerError(`Docker could not be started (${config.docker}): ${error.message}`));
    });
    child.once('close', (code) => {
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') });
    });
  });
  // The client may exit before it reads its input; its exit code reports that, so the write error is not needed.
  child.stdin.on('error', () => {});
  child.stdin.end(options.input ?? '');
  return { child, exchange };
}

/** Whether the docker client failed, rather than the command it ran. Exit code 125 is docker's own failure. */
function isDockerFailure(result: Exchange): boolean {
  return DOCKER_MESSAGE.test(result.stderr) || (result.code === 125 && result.stderr.trim() !== '');
}

function dockerFailure(config: ContainerToolsConfig, result: Exchange): DockerError {
  const detail = result.stderr.trim() || `exit code ${result.code}`;
  return new DockerError(`Docker could not run in container "${config.container}": ${detail}`);
}

/**
 * The container is checked once with `docker inspect`: it must exist and be running. Every later call uses the
 * id that check found, so a container of the same name that replaces it is refused instead of used. A failed
 * check is not remembered, so the next tool call checks again.
 */
interface Sandbox {
  config: ContainerToolsConfig;
  id(): Promise<string>;
}

function createSandbox(config: ContainerToolsConfig): Sandbox {
  let checked: Promise<string> | undefined;
  const inspect = async (): Promise<string> => {
    const result = await startDocker(config, [
      'inspect',
      '--format',
      '{{.Id}} {{.State.Running}}',
      config.container,
    ], { collect: true }).exchange;
    if (result.code !== 0 || isDockerFailure(result)) throw dockerFailure(config, result);
    const [id, running] = result.stdout.toString('utf8').trim().split(' ');
    if (!id || running !== 'true') throw new DockerError(`Container "${config.container}" is not running`);
    return id;
  };
  return {
    config,
    id() {
      checked ??= inspect().catch((error: unknown) => {
        checked = undefined;
        throw error;
      });
      return checked;
    },
  };
}

function execArgs(id: string, argv: string[], cwd?: string): string[] {
  return ['exec', '-i', ...(cwd ? ['-w', cwd] : []), id, ...argv];
}

/** Runs a command in the container to its end and returns its output. A docker failure is an error. */
async function runInContainer(sandbox: Sandbox, argv: string[], options: StartOptions = {}): Promise<Exchange> {
  const id = await sandbox.id();
  const result = await startDocker(sandbox.config, execArgs(id, argv, options.cwd), {
    ...options,
    collect: true,
  }).exchange;
  if (isDockerFailure(result)) throw dockerFailure(sandbox.config, result);
  return result;
}

/**
 * Runs the command in a session of its own, so it and everything it starts share one process group, led by the
 * command. Job control cannot give it that: a shell started by `docker exec` has no terminal, and dash, the
 * `sh` of Debian images, then turns `set -m` off. `setsid` is in util-linux and busybox, so in any image with a
 * shell worth running commands in; one without it is refused, because its commands could never be stopped.
 * The command's stderr joins its stdout, so docker's stderr is only docker's own messages. Writing the command's
 * id to the file lets a later docker call find it, because killing the docker client does not stop anything
 * inside the container. A command whose id cannot be recorded is stopped at once: it could never be stopped later.
 *
 * The claim comes before the start. A stop that reaches the container first takes the claim, and this command
 * then exits without running anything: a slow `docker exec` cannot start a command that a stop has already
 * reported as stopped. A command that makes its own session (setsid, a daemon) leaves the group, so a timeout or
 * an abort does not stop it: it keeps running in the container until the container is removed at the end of the
 * run. What a timeout or an abort stops is the command and the processes still in its group, not everything the
 * command started.
 */
export const RUN_COMMAND = [
  // The shell's own notices ("Done", "Terminated") are not the command's output: they are dropped, and only
  // the wrapper's own messages keep the original stderr.
  'exec 3>&2 2>/dev/null',
  'if ! command -v setsid >/dev/null; then',
  '  echo "sakuban: this container image has no setsid, so a command run in it could not be stopped" >&3',
  '  exit 126',
  'fi',
  'if ! mkdir "$1.claim" 2>/dev/null; then',
  // Only a stop makes this claim before the command does, so the command must not run. Anything else is an error.
  '  [ -d "$1.claim" ] || { echo "sakuban: cannot claim the command in $1" >&3; exit 126; }',
  '  rmdir "$1.claim" 2>/dev/null',
  '  exit 130',
  'fi',
  // A background child of a shell without job control is not a group leader, so setsid makes its new session
  // in the same process rather than forking: the id recorded is the group's.
  'setsid sh -lc "$2" </dev/null 2>&1 &',
  'job=$!',
  'if ! echo "$job" > "$1"; then',
  '  kill -KILL "-$job" 2>/dev/null',
  '  rm -f -- "$1"',
  '  rmdir "$1.claim" 2>/dev/null',
  '  echo "sakuban: cannot record the process id in $1" >&3',
  '  exit 126',
  'fi',
  'wait "$job"',
  'status=$?',
  // The id goes before the claim: a stop that finds no claim then knows the command has ended.
  'rm -f -- "$1"',
  'rmdir "$1.claim" 2>/dev/null',
  'exit "$status"',
].join('\n');

/**
 * Stops the command recorded in the file: TERM to its whole process group, then KILL after two seconds. Its first
 * step is to take the claim. Taking it means the command has not started and never will, so there is nothing to
 * stop. Losing it means the command has started and will record its id within about ten seconds; a claim that
 * goes away first means the command ended on its own. Exits 1 when the command cannot be stopped, so a command
 * that survives, or that never records itself, is an error and never a silent success.
 *
 * A group is named as a negative id after the signal, with no `--`: dash's `kill` reads `--` as a bad number and
 * sends nothing, while dash, bash and busybox all read a negative id that follows the signal as a group.
 */
export const STOP_COMMAND = [
  'if mkdir "$1.claim" 2>/dev/null; then exit 0; fi',
  '[ -d "$1.claim" ] || { echo "sakuban: cannot claim the command in $1" >&2; exit 1; }',
  'i=0',
  'while [ ! -s "$1" ] && [ -d "$1.claim" ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done',
  'if [ ! -s "$1" ]; then',
  '  [ -d "$1.claim" ] || exit 0',
  '  echo "sakuban: the command did not record itself, so it may still be running" >&2',
  '  exit 1',
  'fi',
  'job=$(cat -- "$1")',
  // Recorded but not yet in its own session: a stop that arrives just after the start can come before setsid.
  'i=0',
  'while ! kill -0 "-$job" 2>/dev/null && kill -0 "$job" 2>/dev/null && [ "$i" -lt 10 ]; do sleep 0.1; i=$((i + 1)); done',
  // Still no group by that id: either the command has ended, or it is not a group's leader and a group kill would
  // miss what it started. The second must not pass for a stop.
  'if ! kill -0 "-$job" 2>/dev/null; then',
  '  kill -0 "$job" 2>/dev/null || exit 0',
  '  kill -KILL "$job" 2>/dev/null',
  '  echo "sakuban: the command had no process group of its own, so what it started may still be running" >&2',
  '  exit 1',
  'fi',
  'kill -TERM "-$job" 2>/dev/null',
  'i=0',
  'while kill -0 "-$job" 2>/dev/null; do',
  '  [ "$i" -lt 20 ] || kill -KILL "-$job" 2>/dev/null',
  '  [ "$i" -lt 40 ] || { echo "sakuban: the command did not stop" >&2; exit 1; }',
  '  sleep 0.1',
  '  i=$((i + 1))',
  'done',
  'exit 0',
].join('\n');

/** Returns why the command could not be stopped, or nothing when it is stopped. Never throws. */
async function stopInside(sandbox: Sandbox, pidFile: string): Promise<string | undefined> {
  try {
    const result = await runInContainer(sandbox, ['sh', '-c', STOP_COMMAND, 'sh', pidFile]);
    return result.code === 0 ? undefined : result.stderr.trim() || `exit code ${result.code}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const IMAGE_TYPES: Partial<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * Streams a file from the container so Pi's read can keep only the lines it shows. Aborting stops the docker
 * client; the command inside then ends on its own when its output has no reader.
 */
async function* streamFromContainer(
  sandbox: Sandbox,
  argv: string[],
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const id = await sandbox.id();
  const { child, exchange } = startDocker(sandbox.config, execArgs(id, argv));
  const onAbort = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const chunk of child.stdout as AsyncIterable<Uint8Array>) yield chunk;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  const result = await exchange;
  if (isDockerFailure(result)) throw dockerFailure(sandbox.config, result);
  if (result.code !== 0) throw new Error(result.stderr.trim() || `cannot read ${argv[argv.length - 1]}`);
}

/**
 * Starts the command and streams its output. Abort and timeout both stop the command's process group inside the
 * container and wait for that stop to finish before they report, so the result never describes that group still
 * running. A process that detached into its own session is outside the group: it is not stopped here, and it runs
 * until the container is removed at the end of the run.
 */
async function runBash(
  sandbox: Sandbox,
  guestCwd: string,
  command: string,
  options: Parameters<BashOperations['exec']>[2],
): Promise<{ exitCode: number | null }> {
  const { onData, signal, timeout } = options;
  if (signal?.aborted) throw new Error('aborted');
  const id = await sandbox.id();
  if (signal?.aborted) throw new Error('aborted');

  const pidFile = `/tmp/sakuban-command-${randomUUID()}.pid`;
  let life: BashLife = { phase: 'starting' };
  let stopping: Promise<string | undefined> | undefined;
  // Reading state through functions keeps TypeScript from narrowing `life` and `stopping` across the awaits.
  const now = (): BashLife => life;
  const pendingStop = (): Promise<string | undefined> | undefined => stopping;
  const started = startDocker(
    sandbox.config,
    execArgs(id, ['sh', '-c', RUN_COMMAND, 'sh', pidFile, command], guestCwd),
    {
      onStdout: onData,
      onSpawn: () => {
        life = nextBashLife(life, { type: 'SPAWNED' });
      },
    },
  );
  const { child, exchange } = started;

  const stop = (reason: StopReason): void => {
    if (now().phase !== 'starting' && now().phase !== 'running') return;
    life = nextBashLife(life, { type: 'STOP', reason });
    stopping = stopInside(sandbox, pidFile).finally(() => {
      // The docker client would otherwise keep waiting; the command itself is already stopped by now.
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
  };
  const onAbort = () => stop('aborted');
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = timeout && timeout > 0 ? setTimeout(() => stop('timed-out'), timeout * 1000) : undefined;

  try {
    const result = await exchange;
    const before = now();
    const reason = before.phase === 'stopping' ? before.reason : undefined;
    life = nextBashLife(life, { type: 'EXITED' });
    const pending = pendingStop();
    const stopFailure = pending ? await pending : undefined;
    if (reason) {
      if (stopFailure) {
        throw new DockerError(
          `The command could not be stopped in container "${sandbox.config.container}" and may still be running: ${stopFailure}`,
        );
      }
      throw new Error(reason === 'aborted' ? 'aborted' : `timeout:${timeout}`);
    }
    if (isDockerFailure(result)) throw dockerFailure(sandbox.config, result);
    if (result.stderr.trim()) onData(Buffer.from(result.stderr));
    return { exitCode: result.code };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * The four tools' operations. File operations receive paths that are already in the container, so they do
 * not map again. Bash maps its working folder, because Pi gives it the folder on the host.
 */
function createOperations(config: ContainerToolsConfig, localCwd: string) {
  const sandbox = createSandbox(config);
  const mustRun = async (argv: string[], what: string, input?: string): Promise<Buffer> => {
    const result = await runInContainer(sandbox, argv, { input });
    if (result.code !== 0) throw new Error(result.stderr.trim() || `${what} (exit code ${result.code})`);
    return result.stdout;
  };
  const access = async (filePath: string, argv: string[]): Promise<void> => {
    const result = await runInContainer(sandbox, argv);
    if (result.code !== 0) throw new Error(`ENOENT: no such file or directory, access '${filePath}'`);
  };

  const read: ReadOperations = {
    readFile: (filePath) => mustRun(['cat', '--', filePath], `cannot read ${filePath}`),
    access: (filePath) => access(filePath, ['test', '-r', filePath]),
    detectImageMimeType: async (filePath) => IMAGE_TYPES[path.posix.extname(filePath).toLowerCase()] ?? null,
    createReadStream: (filePath, { signal }) => streamFromContainer(sandbox, ['cat', '--', filePath], signal),
  };
  const write: WriteOperations = {
    // Content goes through standard input, so it never appears on a command line.
    writeFile: async (filePath, content) => {
      await mustRun(['sh', '-c', 'cat > "$1"', 'sh', filePath], `cannot write ${filePath}`, content);
    },
    mkdir: async (dirPath) => {
      await mustRun(['mkdir', '-p', '--', dirPath], `cannot create ${dirPath}`);
    },
  };
  const edit: EditOperations = {
    readFile: read.readFile,
    writeFile: write.writeFile,
    access: (filePath) => access(filePath, ['sh', '-c', 'test -r "$1" && test -w "$1"', 'sh', filePath]),
  };
  const bash: BashOperations = {
    exec: (command, cwd, options) =>
      runBash(sandbox, guestPath(cwd, localCwd, config.workspace), command, options),
  };
  return { read, write, edit, bash };
}

/** Maps the `path` of a file tool's arguments into the container; the other arguments pass through. */
function withGuestPath(params: unknown, localCwd: string, workspace: string): unknown {
  const args = params as { path: string };
  return { ...args, path: guestPath(args.path, localCwd, workspace) };
}

export default function containerTools(pi: ExtensionAPI): void {
  // Throws here, at load, when the container, workspace or docker program is not configured.
  const config = readConfig(process.env);
  const localCwd = process.cwd();
  const ops = createOperations(config, localCwd);

  // The file tools get the container path before Pi resolves it, and no context: Pi then resolves against the
  // workspace, not the host folder. Pi still runs on the host, and its read probe (path-utils.ts
  // resolveReadPathAsync) checks on the host whether a workspace path exists, and may use a variant of its name if
  // one does. So the boundary covers file contents and commands; it does not hide whether a host path exists.
  const read = createReadTool(config.workspace, { operations: ops.read });
  pi.registerTool({
    ...read,
    execute: (id, params, signal, onUpdate) =>
      read.execute(id, withGuestPath(params, localCwd, config.workspace), signal, onUpdate),
  });
  const write = createWriteTool(config.workspace, { operations: ops.write });
  pi.registerTool({
    ...write,
    execute: (id, params, signal, onUpdate) =>
      write.execute(id, withGuestPath(params, localCwd, config.workspace), signal, onUpdate),
  });
  const edit = createEditTool(config.workspace, { operations: ops.edit });
  pi.registerTool({
    ...edit,
    execute: (id, params, signal, onUpdate) =>
      edit.execute(id, withGuestPath(params, localCwd, config.workspace), signal, onUpdate),
  });
  // The session environment is host-side (PI_* variables that never reach the container), so it is not offered.
  pi.registerTool(createBashTool(config.workspace, { operations: ops.bash, exposeSessionEnvironment: false }));

  pi.on('user_bash', () => ({ operations: ops.bash }));

  pi.on('before_agent_start', (event) => {
    const note = `Current working directory: ${config.workspace} (inside a container; the tools cannot reach the host)`;
    const local = `Current working directory: ${localCwd}`;
    return {
      systemPrompt: event.systemPrompt.includes(local)
        ? event.systemPrompt.replace(local, note)
        : `${event.systemPrompt}\n\n${note}`,
    };
  });
}
