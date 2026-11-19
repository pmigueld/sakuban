// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import containerTools, {
  DockerError,
  guestPath,
  nextBashLife,
  readConfig,
  RUN_COMMAND,
  STOP_COMMAND,
  type BashLife,
} from '../agents/pi-container-tools.ts';
import { dockerProgram } from '../isolation.ts';

// Pi provides these at load time. The fakes expose the operations they were given, and run them the way Pi's
// tools do, so a round trip exercises the extension's real operations against the fake docker.
vi.mock('@earendil-works/pi-coding-agent', () => {
  const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
  return {
    createReadTool: (cwd: string, options: { operations?: any } = {}) => ({
      name: 'read',
      label: 'read',
      description: 'read',
      parameters: {},
      cwd,
      operations: options.operations,
      async execute(_id: string, params: { path: string }) {
        const chunks: Buffer[] = [];
        await options.operations.access(params.path);
        for await (const chunk of options.operations.createReadStream(params.path, {})) chunks.push(Buffer.from(chunk));
        return { content: [{ type: 'text', text: Buffer.concat(chunks).toString('utf8') }] };
      },
    }),
    createWriteTool: (cwd: string, options: { operations?: any } = {}) => ({
      name: 'write',
      label: 'write',
      description: 'write',
      parameters: {},
      cwd,
      operations: options.operations,
      async execute(_id: string, params: { path: string; content: string }) {
        await options.operations.mkdir(dirOf(params.path));
        await options.operations.writeFile(params.path, params.content);
        return { content: [{ type: 'text', text: `Successfully wrote to ${params.path}` }] };
      },
    }),
    createEditTool: (cwd: string, options: { operations?: any } = {}) => ({
      name: 'edit',
      label: 'edit',
      description: 'edit',
      parameters: {},
      cwd,
      operations: options.operations,
      async execute(_id: string, params: { path: string; edits: Array<{ oldText: string; newText: string }> }) {
        await options.operations.access(params.path);
        let text = (await options.operations.readFile(params.path)).toString('utf8');
        for (const edit of params.edits) text = text.replace(edit.oldText, edit.newText);
        await options.operations.writeFile(params.path, text);
        return { content: [{ type: 'text', text: `Successfully replaced ${params.edits.length} block(s) in ${params.path}.` }] };
      },
    }),
    createBashTool: (cwd: string, options: { operations?: any } = {}) => ({
      name: 'bash',
      label: 'bash',
      description: 'bash',
      parameters: {},
      cwd,
      operations: options.operations,
    }),
  };
});

const FAKE_DOCKER = path.join(import.meta.dirname, 'fixtures', 'fake-docker.mjs');
const FAKE_CONTAINER = 'sakuban-test';
const WORKSPACE = '/work/repo';
const ENV_KEYS = ['SAKUBAN_TOOLS_CONTAINER', 'SAKUBAN_TOOLS_WORKSPACE', 'SAKUBAN_DOCKER', 'SAKUBAN_UNRELATED_SECRET', 'PATH'];
// A stand-in for setsid(1) where the machine has none, last on PATH so a real one wins.
const FIXTURE_BIN = path.join(import.meta.dirname, 'fixtures', 'bin');

let base: string;
let hostCwd: string;
let root: string;
let logFile: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'pi-container-tools-'));
  hostCwd = path.join(base, 'host-folder');
  root = path.join(base, 'container');
  logFile = path.join(base, 'docker.log');
  mkdirSync(hostCwd);
  mkdirSync(path.join(root, 'work', 'repo'), { recursive: true });
  mkdirSync(path.join(root, 'tmp'));
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.SAKUBAN_TOOLS_CONTAINER = FAKE_CONTAINER;
  process.env.SAKUBAN_TOOLS_WORKSPACE = WORKSPACE;
  process.env.SAKUBAN_DOCKER = writeDockerShim(FAKE_CONTAINER);
  process.env.SAKUBAN_UNRELATED_SECRET = 'host-only-secret';
  process.env.PATH = `${savedEnv.PATH ?? ''}${path.delimiter}${FIXTURE_BIN}`;
  // Pi's folder on the host. The extension reads it once, at load.
  vi.spyOn(process, 'cwd').mockReturnValue(hostCwd);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  // Nothing may be created in Pi's folder on the host: every write has to land in the fake container's root.
  const leftover = readdirSync(hostCwd);
  rmSync(base, { recursive: true, force: true });
  expect(leftover).toEqual([]);
});

/**
 * The docker program the extension starts: a shell shim that gives the fake exactly its own configuration, so
 * the environment the fake sees is the extension's environment plus this configuration. `extra` adds settings
 * for the fake, such as a delay before an exec starts.
 */
function writeDockerShim(container: string, extra: Record<string, string> = {}): string {
  const shim = path.join(base, `docker-${container}`);
  const extraEnv = Object.entries(extra)
    .map(([name, value]) => ` ${name}='${value}'`)
    .join('');
  writeFileSync(
    shim,
    [
      '#!/bin/sh',
      // The names of the variables the docker client was given, taken before they are cleared below.
      'received=$(/usr/bin/env | /usr/bin/sed -n "s/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p" | /usr/bin/sort | /usr/bin/tr "\\n" ",")',
      `exec /usr/bin/env -i PATH="$PATH" HOME="$HOME" FAKE_DOCKER_RECEIVED="$received" FAKE_DOCKER_ROOT='${root}' FAKE_DOCKER_CONTAINER='${container}' FAKE_DOCKER_LOG='${logFile}'${extraEnv} '${process.execPath}' '${FAKE_DOCKER}' "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(shim, 0o755);
  return shim;
}

interface FakePi {
  tools: Map<string, any>;
  handlers: Map<string, (event: any, ctx?: any) => any>;
  registerTool(tool: { name: string }): void;
  on(event: string, handler: (event: any, ctx?: any) => any): void;
}

function load(): FakePi {
  const pi: FakePi = {
    tools: new Map(),
    handlers: new Map(),
    registerTool(tool) {
      this.tools.set(tool.name, tool);
    },
    on(event, handler) {
      this.handlers.set(event, handler);
    },
  };
  containerTools(pi as unknown as Parameters<typeof containerTools>[0]);
  return pi;
}

interface LogLine {
  args: string[];
  env: string[];
}

function readLog(): LogLine[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogLine);
}

/** The docker commands run for one tool call, with the inspect that checks the container once at the start. */
function execCalls(): string[][] {
  return readLog()
    .map((line) => line.args)
    .filter((args) => args[0] === 'exec');
}

function inRoot(relative: string): string {
  return path.join(root, WORKSPACE.slice(1), relative);
}

function runBash(pi: FakePi, command: string, options: { timeout?: number; signal?: AbortSignal } = {}) {
  const chunks: Array<{ at: number; text: string }> = [];
  const exec = pi.tools.get('bash').operations.exec as (
    command: string,
    cwd: string,
    options: { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number },
  ) => Promise<{ exitCode: number | null }>;
  const started = performance.now();
  const done = exec(command, hostCwd, {
    onData: (data) => chunks.push({ at: performance.now() - started, text: data.toString('utf8') }),
    signal: options.signal,
    timeout: options.timeout,
  });
  return {
    done,
    chunks,
    output: () => chunks.map((chunk) => chunk.text).join(''),
  };
}

/** Whether a process is alive; a zombie is not, since it has already stopped. */
function isRunning(pid: number): boolean {
  try {
    const stat = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return stat !== '' && !stat.startsWith('Z');
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until the condition holds, so a test can act once a command has really started. */
async function waitFor(condition: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the command to start');
    await sleep(20);
  }
}

describe('guestPath', () => {
  const LOCAL = '/h/proj';

  it.each([
    ['', WORKSPACE],
    ['   ', WORKSPACE],
    ['@', WORKSPACE],
    ['src/a.ts', '/work/repo/src/a.ts'],
    ['@src/a.ts', '/work/repo/src/a.ts'],
    ['./src/../a.ts', '/work/repo/a.ts'],
    ['../x', '/work/x'],
    ['/h/proj', WORKSPACE],
    ['/h/proj/', WORKSPACE],
    ['/h/proj/src/a.ts', '/work/repo/src/a.ts'],
    ['/h/proj/a/../../proj/b', '/work/repo/b'],
    ['/h/proj/../proj/c', '/work/repo/c'],
    ['/h/proj/..foo', '/work/repo/..foo'],
    ['/h/proj/../x', '/h/x'],
    ['/h/proj2/x', '/h/proj2/x'],
    ['/h/projx', '/h/projx'],
    ['/work/repo/x', '/work/repo/x'],
    ['/etc/hosts', '/etc/hosts'],
    ['/', '/'],
  ])('maps %j to %s', (input, expected) => {
    expect(guestPath(input, LOCAL, WORKSPACE)).toBe(expected);
  });

  const WIN_LOCAL = 'C:\\Users\\pm\\proj';

  it.each([
    ['C:\\Users\\pm\\proj\\src\\a.ts', '/work/repo/src/a.ts'],
    ['c:/users/PM/proj/src/a.ts', '/work/repo/src/a.ts'],
    ['C:\\Users\\pm\\proj', WORKSPACE],
    ['C:\\Users\\pm\\proj\\..\\proj\\x', '/work/repo/x'],
    ['C:\\Users\\pm\\proj2\\x', '/C:/Users/pm/proj2/x'],
    ['D:\\other\\x', '/D:/other/x'],
    ['src\\a.ts', '/work/repo/src/a.ts'],
    ['..\\x', '/work/x'],
  ])('maps the Windows path %j to %s', (input, expected) => {
    expect(guestPath(input, WIN_LOCAL, WORKSPACE)).toBe(expected);
  });
});

describe('configuration', () => {
  it('refuses to start without a container, so the tools never fall back to the host', () => {
    delete process.env.SAKUBAN_TOOLS_CONTAINER;
    expect(() => readConfig(process.env)).toThrow(/SAKUBAN_TOOLS_CONTAINER is not set/);
    process.env.SAKUBAN_TOOLS_CONTAINER = '   ';
    expect(() => readConfig(process.env)).toThrow(/SAKUBAN_TOOLS_CONTAINER is not set/);
  });

  it('fails Pi at load when no container is named', () => {
    delete process.env.SAKUBAN_TOOLS_CONTAINER;
    expect(() => load()).toThrow(/SAKUBAN_TOOLS_CONTAINER is not set/);
  });

  it('refuses a container name that docker would read as a flag or a path', () => {
    expect(() => readConfig({ SAKUBAN_TOOLS_CONTAINER: '-it', SAKUBAN_DOCKER: '/usr/bin/docker' })).toThrow(
      /not a container name/,
    );
    expect(() => readConfig({ SAKUBAN_TOOLS_CONTAINER: 'a/b', SAKUBAN_DOCKER: '/usr/bin/docker' })).toThrow(
      /not a container name/,
    );
  });

  it('requires the docker program to be an absolute path', () => {
    expect(() => readConfig({ SAKUBAN_TOOLS_CONTAINER: 'c', SAKUBAN_DOCKER: 'docker' })).toThrow(/absolute path/);
    expect(() => readConfig({ SAKUBAN_TOOLS_CONTAINER: 'c' })).toThrow(/absolute path/);
    expect(() => readConfig({ SAKUBAN_TOOLS_CONTAINER: 'c', SAKUBAN_DOCKER: './docker' })).toThrow(/absolute path/);
  });

  it('requires an absolute workspace inside the container', () => {
    expect(() =>
      readConfig({ SAKUBAN_TOOLS_CONTAINER: 'c', SAKUBAN_DOCKER: '/usr/bin/docker', SAKUBAN_TOOLS_WORKSPACE: 'repo' }),
    ).toThrow(/absolute path inside the container/);
  });

  it('reads the defaults', () => {
    expect(readConfig({ SAKUBAN_TOOLS_CONTAINER: 'c', SAKUBAN_DOCKER: '/usr/bin/docker' })).toEqual({
      container: 'c',
      workspace: '/work/repo',
      docker: '/usr/bin/docker',
    });
  });

  it('registers the four tools, the user shell hook and the system-prompt note', () => {
    const pi = load();
    expect([...pi.tools.keys()].sort()).toEqual(['bash', 'edit', 'read', 'write']);
    expect(pi.handlers.has('user_bash')).toBe(true);
    const prompt = pi.handlers.get('before_agent_start')!({ systemPrompt: `x\nCurrent working directory: ${hostCwd}\ny` });
    expect(prompt.systemPrompt).toContain(`Current working directory: ${WORKSPACE} (inside a container`);
    expect(prompt.systemPrompt).not.toContain(hostCwd);
  });
});

describe('file tools', () => {
  it('writes, edits and reads through the container, and only under the fake root', async () => {
    const pi = load();
    await pi.tools.get('write').execute('1', { path: 'src/a.txt', content: 'hello world\n' });
    expect(readFileSync(inRoot('src/a.txt'), 'utf8')).toBe('hello world\n');

    // The host path of the same file, inside Pi's folder, is rebased onto the same container file.
    await pi.tools.get('edit').execute('2', {
      path: path.join(hostCwd, 'src', 'a.txt'),
      edits: [{ oldText: 'world', newText: 'there' }],
    });
    expect(readFileSync(inRoot('src/a.txt'), 'utf8')).toBe('hello there\n');

    const read = await pi.tools.get('read').execute('3', { path: 'src/a.txt' });
    expect(read.content[0].text).toBe('hello there\n');
  });

  it('sends content through standard input, so it is never interpreted by a shell', async () => {
    const pi = load();
    const content = "it's $(touch injected) \"quoted\" `tick`\n";
    await pi.tools.get('write').execute('1', { path: 'tricky.txt', content });
    expect(readFileSync(inRoot('tricky.txt'), 'utf8')).toBe(content);
    expect(existsSync(inRoot('injected'))).toBe(false);
  });

  it('writes outside Pi’s folder as the same path inside the container', async () => {
    const pi = load();
    await pi.tools.get('write').execute('1', { path: '/outside/dir/file.txt', content: 'x' });
    expect(readFileSync(path.join(root, 'outside', 'dir', 'file.txt'), 'utf8')).toBe('x');
    expect(existsSync('/outside/dir/file.txt')).toBe(false);
  });

  it('reports a missing file as an error, and says so for edit', async () => {
    const pi = load();
    await expect(pi.tools.get('read').execute('1', { path: 'missing.txt' })).rejects.toThrow(/ENOENT/);
    await expect(
      pi.tools.get('edit').execute('2', { path: 'missing.txt', edits: [{ oldText: 'a', newText: 'b' }] }),
    ).rejects.toThrow(/ENOENT/);
  });

  it('streams large files in chunks', async () => {
    const pi = load();
    const big = 'x'.repeat(3_000_000);
    writeFileSync(inRoot('big.txt'), big);
    const chunks: number[] = [];
    for await (const chunk of pi.tools.get('read').operations.createReadStream(`${WORKSPACE}/big.txt`, {})) {
      chunks.push(chunk.length);
    }
    expect(chunks.reduce((sum, n) => sum + n, 0)).toBe(big.length);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('detects image types by extension, and nothing else', async () => {
    const pi = load();
    const { operations } = pi.tools.get('read');
    await expect(operations.detectImageMimeType(`${WORKSPACE}/a.PNG`)).resolves.toBe('image/png');
    await expect(operations.detectImageMimeType(`${WORKSPACE}/a.jpeg`)).resolves.toBe('image/jpeg');
    await expect(operations.detectImageMimeType(`${WORKSPACE}/a.txt`)).resolves.toBeNull();
  });
});

describe('bash', () => {
  it('streams output as it arrives, merging the command’s stderr into it', async () => {
    const pi = load();
    const run = runBash(pi, 'echo one; echo err >&2; sleep 1; echo two');
    const result = await run.done;
    expect(result.exitCode).toBe(0);
    expect(run.output()).toContain('one');
    expect(run.output()).toContain('err');
    expect(run.output()).toContain('two');
    const first = run.chunks.find((chunk) => chunk.text.includes('one'))!;
    const last = run.chunks.find((chunk) => chunk.text.includes('two'))!;
    expect(last.at - first.at).toBeGreaterThan(500);
  }, 15_000);

  it('reports the exit code faithfully', async () => {
    const pi = load();
    expect((await runBash(pi, 'echo out; exit 3').done).exitCode).toBe(3);
    expect((await runBash(pi, 'exit 0').done).exitCode).toBe(0);
  });

  it('reports a command killed by a signal with the shell convention, 128 plus the signal', async () => {
    const pi = load();
    expect((await runBash(pi, 'kill -KILL $$').done).exitCode).toBe(137);
  });

  it('runs in the workspace', async () => {
    const pi = load();
    const run = runBash(pi, 'pwd');
    await run.done;
    expect(run.output().trim()).toBe(realpathSync(inRoot('.')));
  });

  it('turns a docker failure into an error that says the container is missing', async () => {
    process.env.SAKUBAN_TOOLS_CONTAINER = 'not-there';
    const pi = load();
    const error = await runBash(pi, 'echo hi').done.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DockerError);
    expect((error as Error).message).toMatch(/could not run in container "not-there": .*No such object/);
  });

  it('stops the command inside the container when a timeout expires, including what it started', async () => {
    const pi = load();
    const run = runBash(pi, 'echo $$ > pid.txt; sleep 30 & echo $! > child.txt; wait', { timeout: 1 });
    await expect(run.done).rejects.toThrow('timeout:1');
    const pids = [readFileSync(inRoot('pid.txt'), 'utf8'), readFileSync(inRoot('child.txt'), 'utf8')].map(Number);
    await sleep(200);
    for (const pid of pids) expect(isRunning(pid)).toBe(false);
  }, 15_000);

  it('stops the command inside the container when the signal aborts, including what it started', async () => {
    const pi = load();
    const controller = new AbortController();
    const run = runBash(pi, 'echo $$ > pid.txt; sleep 30 & echo $! > child.txt; wait', { signal: controller.signal });
    await waitFor(() => existsSync(inRoot('child.txt')));
    controller.abort();
    await expect(run.done).rejects.toThrow('aborted');
    const pids = [readFileSync(inRoot('pid.txt'), 'utf8'), readFileSync(inRoot('child.txt'), 'utf8')].map(Number);
    await sleep(200);
    for (const pid of pids) expect(isRunning(pid)).toBe(false);
  }, 15_000);

  it('never lets a detached child write after its command was aborted or timed out', async () => {
    const pi = load();
    // A subshell that writes a marker three seconds later. The command is stopped while the subshell waits, so
    // the marker must never appear, whichever way the command ends. The delay leaves room for the one-second
    // timeout and the stop itself, which starts a docker client of its own: with the marker due at the same
    // moment as the timeout, the test would measure how fast a process starts, not whether the stop holds.
    const command = '(sleep 3; echo leaked > marker.txt) & echo started; sleep 30';

    const aborted = new AbortController();
    const first = runBash(pi, command, { signal: aborted.signal });
    await waitFor(() => first.output().includes('started'));
    aborted.abort();
    await expect(first.done).rejects.toThrow('aborted');

    const second = runBash(pi, command, { timeout: 1 });
    await expect(second.done).rejects.toThrow('timeout:1');

    // Past the moment the second command's marker was due.
    await sleep(3500);
    expect(existsSync(inRoot('marker.txt'))).toBe(false);
  }, 20_000);

  it('a docker exec that is slow to start does not run its command once a timeout has stopped it', async () => {
    // The exec that starts the command is slow, so the timeout's stop reaches the container first. The stop takes
    // the claim, the timeout is what gets reported (not a failure), and the command never runs.
    process.env.SAKUBAN_DOCKER = writeDockerShim(FAKE_CONTAINER, {
      FAKE_DOCKER_DELAY_EXEC_MS: '1000',
      FAKE_DOCKER_DELAY_EXEC_MATCH: 'setsid',
    });
    const pi = load();
    await expect(runBash(pi, 'echo ran > ran.txt', { timeout: 0.2 }).done).rejects.toThrow('timeout:0.2');
    await sleep(1500);
    expect(existsSync(inRoot('ran.txt'))).toBe(false);
    const tmp = readdirSync(path.join(root, 'tmp'));
    expect(tmp.filter((name) => name.endsWith('.claim'))).toHaveLength(1);
    expect(tmp.filter((name) => name.endsWith('.pid'))).toEqual([]);
  }, 15_000);

  it('refuses to run a command in an image without setsid, because it could never be stopped', async () => {
    // A container whose PATH has a shell and nothing else.
    const bare = path.join(base, 'bare-bin');
    mkdirSync(bare);
    execFileSync('ln', ['-s', '/bin/sh', path.join(bare, 'sh')]);
    process.env.PATH = bare;
    const pi = load();
    const run = runBash(pi, 'echo ran > ran.txt');
    expect((await run.done).exitCode).toBe(126);
    expect(run.output()).toContain('sakuban: this container image has no setsid');
    expect(existsSync(inRoot('ran.txt'))).toBe(false);
  });

  it('gives the docker client only PATH, HOME and which Docker to use, and never the host variables', async () => {
    process.env.DOCKER_CONTEXT = 'colima';
    const pi = load();
    await pi.tools.get('write').execute('1', { path: 'env-check.txt', content: 'x' });
    await runBash(pi, 'true').done;
    const lines = readLog();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const names = line.env.filter((name) => !name.startsWith('FAKE_DOCKER_'));
      expect(names).toEqual(['DOCKER_CONTEXT', 'HOME', 'PATH']);
      expect(line.env).not.toContain('SAKUBAN_UNRELATED_SECRET');
    }
    delete process.env.DOCKER_CONTEXT;
  });

  it('checks the container once and then uses the id it found', async () => {
    const pi = load();
    await pi.tools.get('write').execute('1', { path: 'a.txt', content: 'x' });
    await runBash(pi, 'true').done;
    const inspects = readLog().filter((line) => line.args[0] === 'inspect');
    expect(inspects).toHaveLength(1);
    const id = 'fa4e0c0de0000000000000000000000000000000000000000000000000000001';
    for (const args of execCalls()) expect(args).toContain(id);
  });

  it('turns a missing docker program into an error that says so', async () => {
    process.env.SAKUBAN_DOCKER = path.join(base, 'no-such-docker');
    const pi = load();
    await expect(pi.tools.get('read').execute('1', { path: 'a.txt' })).rejects.toThrow(/could not be started/);
  });
});

describe('the bash command’s life', () => {
  const step = (life: BashLife, ...events: Parameters<typeof nextBashLife>[1][]) =>
    events.reduce((current, event) => nextBashLife(current, event), life);

  it('moves from starting to running, then stopping, then ended', () => {
    const life = step({ phase: 'starting' }, { type: 'SPAWNED' });
    expect(life).toEqual({ phase: 'running' });
    expect(step(life, { type: 'STOP', reason: 'aborted' })).toEqual({ phase: 'stopping', reason: 'aborted' });
    expect(step(life, { type: 'EXITED' })).toEqual({ phase: 'ended' });
  });

  it('keeps the first reason: a timeout and an abort do not both claim the result', () => {
    const stopping = step({ phase: 'running' }, { type: 'STOP', reason: 'timed-out' });
    expect(step(stopping, { type: 'STOP', reason: 'aborted' })).toEqual({ phase: 'stopping', reason: 'timed-out' });
  });

  it('accepts no stop after the command has ended, and no spawn after it has ended', () => {
    const ended: BashLife = { phase: 'ended' };
    expect(step(ended, { type: 'STOP', reason: 'aborted' })).toEqual({ phase: 'ended' });
    expect(step(ended, { type: 'SPAWNED' })).toEqual({ phase: 'ended' });
  });

  it('can stop a command that has not reported its start yet', () => {
    expect(step({ phase: 'starting' }, { type: 'STOP', reason: 'timed-out' })).toEqual({
      phase: 'stopping',
      reason: 'timed-out',
    });
  });
});

describe('the claim that orders a stop against the start of its command', () => {
  // The two scripts run on the host shell, where the setsid stand-in is on PATH, so the ordering is checked
  // without docker. $1 is the id file and $2 the command, as the extension passes them.
  const runScript = (script: string, pidFile: string, command = 'true') =>
    spawnSync('sh', ['-c', script, 'sh', pidFile, command], { cwd: base, encoding: 'utf8' });
  const leftovers = (pidFile: string) => readdirSync(path.dirname(pidFile)).filter((name) => name.startsWith(path.basename(pidFile)));

  it('a stop that takes the claim first means the command never starts', () => {
    const pidFile = path.join(base, 'cmd.pid');
    expect(runScript(STOP_COMMAND, pidFile).status).toBe(0);
    expect(runScript(RUN_COMMAND, pidFile, 'echo ran > ran.txt').status).toBe(130);
    expect(existsSync(path.join(base, 'ran.txt'))).toBe(false);
    // The command that lost the claim removes it on its way out, as it does its id file.
    expect(leftovers(pidFile)).toEqual([]);
  });

  it('a command that runs to its end leaves neither its id file nor its claim behind', () => {
    const pidFile = path.join(base, 'cmd.pid');
    expect(runScript(RUN_COMMAND, pidFile, 'echo ran > ran.txt').status).toBe(0);
    expect(readFileSync(path.join(base, 'ran.txt'), 'utf8')).toBe('ran\n');
    expect(leftovers(pidFile)).toEqual([]);
  });

  it('a stop that finds a claim but no recorded id reports failure, never success', () => {
    const pidFile = path.join(base, 'cmd.pid');
    mkdirSync(`${pidFile}.claim`);
    const result = runScript(STOP_COMMAND, pidFile);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/did not record itself/);
  }, 20_000);
});

// ───────────────────────────── With Docker ─────────────────────────────

const docker = dockerProgram({ user: { container: { docker: null } } } as never);
const IMAGE = 'node:24-bookworm';

function dockerReady(): boolean {
  if (!docker) return false;
  try {
    execFileSync(docker, ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore', timeout: 10_000 });
    execFileSync(docker, ['image', 'inspect', IMAGE], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * The real thing: a shell started by `docker exec` has no terminal, so it has no job control, and a stop that
 * relied on one would leave what the command started running. Here the command's whole group must be gone.
 */
describe.skipIf(!dockerReady())('bash, in a real container', () => {
  const container = `sakuban-tools-test-${process.pid}`;
  const inside = (script: string) => execFileSync(docker!, ['exec', container, 'sh', '-c', script], { encoding: 'utf8' });

  beforeAll(() => {
    execFileSync(docker!, ['run', '--detach', '--rm', '--name', container, '--network', 'none', '--user', '1000:1000', '--init', IMAGE, 'sleep', 'infinity'], { stdio: 'ignore' });
  }, 60_000);
  afterAll(() => {
    execFileSync(docker!, ['rm', '--force', container], { stdio: 'ignore' });
  });
  beforeEach(() => {
    process.env.SAKUBAN_DOCKER = docker!;
    process.env.SAKUBAN_TOOLS_CONTAINER = container;
    process.env.SAKUBAN_TOOLS_WORKSPACE = '/tmp';
  });

  it('stops everything a command started when it times out or is aborted', async () => {
    const pi = load();
    const command = '(sleep 3; echo leaked > /tmp/marker.txt) & echo started; sleep 30';

    const aborted = new AbortController();
    const first = runBash(pi, command, { signal: aborted.signal });
    await waitFor(() => first.output().includes('started'), 15_000);
    aborted.abort();
    await expect(first.done).rejects.toThrow('aborted');

    const second = runBash(pi, command, { timeout: 2 });
    await expect(second.done).rejects.toThrow('timeout:2');

    await sleep(3500);
    expect(inside('ls /tmp/marker.txt 2>&1 || true')).toContain('No such file');
    // Only the container's own `sleep infinity` is left.
    expect(inside('ps -eo args | grep -c "^sleep" || true').trim()).toBe('1');
  }, 60_000);
});
