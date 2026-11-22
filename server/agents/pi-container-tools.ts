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
  container: string;
  workspace: string;
  docker: string;
}

const DEFAULT_WORKSPACE = '/work/repo';
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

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

function hostPathRules(localCwd: string): typeof path.posix {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(localCwd) ? path.win32 : path.posix;
}

export function guestPath(input: string, localCwd: string, workspace: string): string {
  const text = input.startsWith('@') ? input.slice(1) : input;
  if (text.trim() === '') return workspace;
  const rules = hostPathRules(localCwd);
  if (!rules.isAbsolute(text)) {
    return path.posix.resolve(workspace, rules === path.win32 ? text.replace(/\\/g, '/') : text);
  }
  const target = rules.normalize(text);
  const relative = rules.relative(rules.normalize(localCwd), target);
  if (relative === '') return workspace;
  const inside = !rules.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${rules.sep}`);
  if (inside) return path.posix.join(workspace, relative.split(rules.sep).join('/'));
  return path.posix.resolve('/', target.split(rules.sep).join('/'));
}

export type StopReason = 'aborted' | 'timed-out';

export type BashLife =
  | { phase: 'starting' }
  | { phase: 'running' }
  | { phase: 'stopping'; reason: StopReason }
  | { phase: 'ended' };

export type BashLifeEvent = { type: 'SPAWNED' } | { type: 'STOP'; reason: StopReason } | { type: 'EXITED' };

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
  collect?: boolean;
  onStdout?: (chunk: Buffer) => void;
  onSpawn?: () => void;
  cwd?: string;
}

const DOCKER_MESSAGE =
  /^(?:docker: |Error response from daemon|Error: No such (?:container|object)|Cannot connect to the Docker daemon)/m;
const STDERR_LIMIT = 64 * 1024;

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
  child.stdin.on('error', () => {});
  child.stdin.end(options.input ?? '');
  return { child, exchange };
}

function isDockerFailure(result: Exchange): boolean {
  return DOCKER_MESSAGE.test(result.stderr) || (result.code === 125 && result.stderr.trim() !== '');
}

function dockerFailure(config: ContainerToolsConfig, result: Exchange): DockerError {
  const detail = result.stderr.trim() || `exit code ${result.code}`;
  return new DockerError(`Docker could not run in container "${config.container}": ${detail}`);
}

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

async function runInContainer(sandbox: Sandbox, argv: string[], options: StartOptions = {}): Promise<Exchange> {
  const id = await sandbox.id();
  const result = await startDocker(sandbox.config, execArgs(id, argv, options.cwd), {
    ...options,
    collect: true,
  }).exchange;
  if (isDockerFailure(result)) throw dockerFailure(sandbox.config, result);
  return result;
}

export const RUN_COMMAND = [
  'exec 3>&2 2>/dev/null',
  'if ! command -v setsid >/dev/null; then',
  '  echo "sakuban: this container image has no setsid, so a command run in it could not be stopped" >&3',
  '  exit 126',
  'fi',
  'if ! mkdir "$1.claim" 2>/dev/null; then',
  '  [ -d "$1.claim" ] || { echo "sakuban: cannot claim the command in $1" >&3; exit 126; }',
  '  rmdir "$1.claim" 2>/dev/null',
  '  exit 130',
  'fi',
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
  'rm -f -- "$1"',
  'rmdir "$1.claim" 2>/dev/null',
  'exit "$status"',
].join('\n');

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
  'i=0',
  'while ! kill -0 "-$job" 2>/dev/null && kill -0 "$job" 2>/dev/null && [ "$i" -lt 10 ]; do sleep 0.1; i=$((i + 1)); done',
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

function withGuestPath(params: unknown, localCwd: string, workspace: string): unknown {
  const args = params as { path: string };
  return { ...args, path: guestPath(args.path, localCwd, workspace) };
}

export default function containerTools(pi: ExtensionAPI): void {
  const config = readConfig(process.env);
  const localCwd = process.cwd();
  const ops = createOperations(config, localCwd);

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
