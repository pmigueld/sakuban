// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SimulatedClock, createActor, fromCallback } from 'xstate';
import { loadUserConfig, scriptsFor, type UserConfig, type WorkspaceScripts } from '../context.ts';
import { scriptLifecycle, startScript, type ScriptEvent, type ScriptHandle, type ScriptOptions } from '../runs/scripts.ts';
import { waitFor } from './helpers.ts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

/** A fresh temporary folder, removed after the test. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sakuban-script-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Run {
  handle: ScriptHandle;
  logFile: string;
}

function run(
  command: string[],
  options: { cwd?: string; timeoutMinutes?: number; killGraceMs?: number; logFile?: string; onSpawn?: (pid: number) => void } = {}
): Run {
  const dir = folder();
  const logFile = options.logFile ?? join(dir, 'script.log');
  const handle = startScript({
    config: { command, timeoutMinutes: options.timeoutMinutes ?? 1 },
    cwd: options.cwd ?? dir,
    env: process.env,
    logFile,
    killGraceMs: options.killGraceMs ?? 500,
    onSpawn: options.onSpawn,
  });
  return { handle, logFile };
}

/** A script run by this Node, so the tests need nothing installed. */
function script(code: string, options: { timeoutMinutes?: number; killGraceMs?: number; onSpawn?: (pid: number) => void } = {}): Run {
  return run([process.execPath, '-e', code], options);
}

/** Whether a process with this pid is still there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('running a command', () => {
  it('runs it to the end, passes, and keeps its output', async () => {
    const code = 'console.log("hello"); console.log("world")';
    const { handle, logFile } = script(code);
    expect(handle.started).toMatchObject({
      command: [process.execPath, '-e', code],
      finishedAt: null,
      exitCode: null,
      signal: null,
      passed: false,
      error: null,
      outputTail: '',
    });

    const result = await handle.done;
    expect(Date.parse(result.startedAt)).not.toBeNaN();
    expect(result.finishedAt).not.toBeNull();
    expect(Date.parse(result.finishedAt!)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
    expect(result.exitCode).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.passed).toBe(true);
    expect(result.error).toBeNull();
    expect(result.outputTail).toBe('hello\nworld');

    // The log names the command at its top, then holds everything it printed.
    const log = readFileSync(logFile, 'utf8');
    expect(log.split('\n')[0]).toBe(`$ ${process.execPath} -e ${code}`);
    expect(log).toContain('\nhello\nworld\n');
  });

  it('fails a command that exits with a code, without calling it an error', async () => {
    const result = await script('console.error("nope"); process.exit(3)').handle.done;
    expect(result.exitCode).toBe(3);
    expect(result.signal).toBeNull();
    expect(result.passed).toBe(false);
    expect(result.error).toBeNull();
    expect(result.outputTail).toBe('nope');
  });

  it('stops a command that takes longer than its time limit', async () => {
    const result = await script('setInterval(() => {}, 1000)', { timeoutMinutes: 0.002 }).handle.done;
    expect(result.passed).toBe(false);
    expect(result.error).toBe('Stopped after 0.002 minutes');
    expect(result.signal).toBe('SIGTERM');
    expect(result.finishedAt).not.toBeNull();
  });

  it('keeps only the last lines the command wrote, not what was already in the log', async () => {
    const dir = folder();
    const logFile = join(dir, 'script.log');
    await run([process.execPath, '-e', 'console.log("first command")'], { logFile }).handle.done;

    const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
    const result = await run([process.execPath, '-e', `console.log(${JSON.stringify(lines)})`], { logFile }).handle.done;
    const tail = result.outputTail.split('\n');
    expect(tail).toHaveLength(40);
    expect(tail[0]).toBe('line 21');
    expect(tail[39]).toBe('line 60');
    expect(result.outputTail).not.toContain('first command');
  });

  it('caps the tail at 4000 characters', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `L${i}:${'x'.repeat(200)}`).join('\n');
    const result = await script(`console.log(${JSON.stringify(lines)})`).handle.done;
    expect(result.outputTail.length).toBe(4000);
    expect(result.outputTail.endsWith(`L39:${'x'.repeat(200)}`)).toBe(true);
  });

  it('hands out the leader’s pid as soon as the command is started', async () => {
    const dir = folder();
    const pidFile = join(dir, 'leader.pid');
    const seen: number[] = [];
    const { handle } = run(
      [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`],
      { onSpawn: (pid) => seen.push(pid) }
    );
    await handle.done;
    expect(seen).toEqual([Number(readFileSync(pidFile, 'utf8'))]);
  });

  it('runs a command even when its pid cannot be written down', async () => {
    const { handle } = script('process.exit(0)', {
      onSpawn: () => {
        throw new Error('cannot record it');
      },
    });
    const result = await handle.done;
    expect(result.exitCode).toBe(0);
    expect(result.passed).toBe(true);
  });
});

describe('stopping a command', () => {
  it('stops everything it started, not only the command itself', async () => {
    const dir = folder();
    const pidFile = join(dir, 'grandchild.pid');
    const code = [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const { handle } = run([process.execPath, '-e', code]);
    await waitFor(() => existsSync(pidFile), 'the grandchild’s pid');
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(grandchild)).toBe(true);

    handle.stop('cancelled');
    const result = await handle.done;
    expect(result.error).toBe('Stopped');
    expect(result.passed).toBe(false);
    await waitFor(() => !alive(grandchild), 'the grandchild to be gone');
  });

  it('stops a command that ignores being asked to stop, after the grace period', async () => {
    const dir = folder();
    const ready = join(dir, 'ready');
    const code = [
      "process.on('SIGTERM', () => {});",
      `require('node:fs').writeFileSync(${JSON.stringify(ready)}, 'ready');`,
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const { handle } = run([process.execPath, '-e', code], { killGraceMs: 200 });
    await waitFor(() => existsSync(ready), 'the command to ignore SIGTERM');
    handle.stop('shutdown');
    const result = await handle.done;
    expect(result.error).toBe('Sakuban stopped while it was running');
    expect(result.signal).toBe('SIGKILL');
  });

  it('does nothing when stopped twice, or after it has ended', async () => {
    const { handle } = script('setInterval(() => {}, 1000)');
    handle.stop('cancelled');
    handle.stop('shutdown');
    const result = await handle.done;
    expect(result.error).toBe('Stopped');
    expect(result.signal).toBe('SIGTERM');
    handle.stop('cancelled'); // the promise has already settled

    const finished = script('process.exit(0)');
    const done = await finished.handle.done;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    finished.handle.stop('cancelled');
    expect(warn).not.toHaveBeenCalled(); // not even the complaint of a stopped actor
    warn.mockRestore();
    expect(done.passed).toBe(true);
    expect(done.error).toBeNull();
  });

  it('gives out what it was when it started, which does not change when it ends', async () => {
    const { handle } = script('process.exit(0)');
    const started = handle.started;
    expect(started.finishedAt).toBeNull();
    const result = await handle.done;
    expect(result.finishedAt).not.toBeNull();
    expect(started).toMatchObject({ finishedAt: null, passed: false, exitCode: null });
    expect(handle.started.finishedAt).toBeNull();
  });

  it('waits for a child that ignores being asked, and stops it before it says it is done', async () => {
    const dir = folder();
    const pidFile = join(dir, 'child.pid');
    const written = join(dir, 'written.txt');
    const childCode = [
      "process.on('SIGTERM', () => {});",
      `setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(written)}, 'x'), 40);`,
    ].join('\n');
    const code = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      `const child = spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const { handle } = run([process.execPath, '-e', code], { killGraceMs: 200 });
    await waitFor(() => existsSync(pidFile) && existsSync(written), 'the child to start writing');
    const child = Number(readFileSync(pidFile, 'utf8'));

    handle.stop('cancelled');
    const result = await handle.done;
    expect(result.error).toBe('Stopped');
    expect(alive(child)).toBe(false);
    // The reviewer's repro: it used to keep writing after the result said it had stopped.
    const size = statSync(written).size;
    await pause(400);
    expect(statSync(written).size).toBe(size);
  });
});

describe('what a command leaves behind', () => {
  it('waits for it even when the command ended by itself, keeping the command’s verdict', async () => {
    const dir = folder();
    const pidFile = join(dir, 'child.pid');
    const ready = join(dir, 'child.ready');
    const childCode = [
      "process.on('SIGTERM', () => {});",
      `require('node:fs').writeFileSync(${JSON.stringify(ready)}, 'ready');`,
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const code = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      `const child = spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      // Only leave once the child is ready to ignore the request its group is about to get.
      'const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
      `while (!fs.existsSync(${JSON.stringify(ready)})) wait(10);`,
      'process.exit(0);',
    ].join('\n');
    const { handle } = run([process.execPath, '-e', code], { killGraceMs: 200 });

    const result = await handle.done;
    expect(result.exitCode).toBe(0);
    expect(result.passed).toBe(true);
    expect(result.error).toBeNull();
    expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  });

  it('does not make a command that leaves nothing behind wait', async () => {
    const startedAt = Date.now();
    const result = await script('process.exit(0)', { killGraceMs: 3000 }).handle.done;
    expect(result.passed).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});

describe('a command that cannot start', () => {
  it('ends at once with the reason when the program is not there', async () => {
    const dir = folder();
    const { handle } = run([join(dir, 'no-such-program')]);
    const result = await handle.done;
    expect(result.finishedAt).not.toBeNull();
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBeNull();
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/^The command could not be started: /);
    expect(result.error).toMatch(/ENOENT/);
  });

  it('ends at once with the reason when the folder it runs in is not there', async () => {
    const dir = folder();
    const { handle } = run([process.execPath, '-e', 'console.log("never")'], { cwd: join(dir, 'missing') });
    const result = await handle.done;
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/^The command could not be started: /);
    expect(result.outputTail).toBe('');
  });
});

// ───────────────────────── The phases, without processes ─────────────────────────

const OPTIONS: ScriptOptions = {
  config: { command: ['the-program', 'an-argument'], timeoutMinutes: 15 },
  cwd: '/tmp',
  env: {},
  logFile: '/dev/null',
  killGraceMs: 5000,
};

/** A command's phases with the process replaced by events the test sends, and time under its control. */
function phases() {
  const effects = { signal: vi.fn(), kill: vi.fn(), finish: vi.fn() };
  let sendBack!: (event: ScriptEvent) => void;
  const clock = new SimulatedClock();
  const actor = createActor(
    scriptLifecycle.provide({
      actions: effects,
      actors: {
        spawn: fromCallback<ScriptEvent, ScriptOptions>(({ sendBack: send }) => {
          sendBack = send;
        }),
        // The test says when the group is gone; the machine never waits for a real one here.
        watchGroup: fromCallback<ScriptEvent, { pid: number | null }>(() => {}),
      },
    }),
    { input: { options: OPTIONS }, clock }
  );
  actor.start();
  return {
    effects,
    clock,
    send: (event: ScriptEvent) => sendBack(event),
    phase: () => actor.getSnapshot().value,
    stopBecause: () => actor.getSnapshot().context.stopBecause,
    leftBehind: () => actor.getSnapshot().context.leftBehind,
  };
}

describe('a command’s phases', () => {
  it('runs, ends by itself, and finishes once its group is empty', () => {
    const command = phases();
    expect(command.phase()).toBe('starting');
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    expect(command.phase()).toBe('running');
    command.send({ type: 'EXITED', code: 0, signal: null });
    expect(command.phase()).toEqual({ reaping: 'terming' });
    expect(command.effects.signal).toHaveBeenCalledTimes(1); // whatever it left is asked to stop
    expect(command.effects.finish).not.toHaveBeenCalled();

    command.send({ type: 'GROUP_GONE' });
    expect(command.phase()).toBe('ended');
    expect(command.effects.kill).not.toHaveBeenCalled();
    expect(command.effects.finish).toHaveBeenCalledTimes(1);
  });

  it('stops once however often it is asked, and kills only after the grace period', () => {
    const command = phases();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    command.send({ type: 'STOP', reason: 'cancelled' });
    expect(command.phase()).toBe('stopping');
    command.send({ type: 'STOP', reason: 'shutdown' });
    expect(command.effects.signal).toHaveBeenCalledTimes(1);
    expect(command.stopBecause()).toBe('cancelled');

    command.clock.increment(OPTIONS.killGraceMs - 1);
    expect(command.effects.kill).not.toHaveBeenCalled();
    command.clock.increment(1);
    expect(command.effects.kill).toHaveBeenCalledTimes(1);

    command.send({ type: 'EXITED', code: null, signal: 'SIGKILL' });
    expect(command.phase()).toEqual({ reaping: 'terming' });
    command.send({ type: 'GROUP_GONE' });
    expect(command.phase()).toBe('ended');
    expect(command.effects.finish).toHaveBeenCalledTimes(1);
  });

  it('keeps the reason it was stopped for, so a later cancel does not relabel a timeout', () => {
    const command = phases();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    command.clock.increment(OPTIONS.config.timeoutMinutes * 60_000);
    expect(command.phase()).toBe('stopping');
    expect(command.stopBecause()).toBe('timeout');
    command.send({ type: 'STOP', reason: 'cancelled' });
    expect(command.stopBecause()).toBe('timeout');
    expect(command.effects.signal).toHaveBeenCalledTimes(1);
    expect(command.phase()).toBe('stopping');
  });

  it('remembers a stop asked for before the process is known', () => {
    const command = phases();
    command.send({ type: 'STOP', reason: 'cancelled' });
    expect(command.phase()).toBe('starting');
    expect(command.effects.signal).not.toHaveBeenCalled();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    expect(command.phase()).toBe('stopping');
    expect(command.effects.signal).toHaveBeenCalledTimes(1);
    expect(command.stopBecause()).toBe('cancelled');
  });

  it('ends a command that could not start without signalling anything', () => {
    const command = phases();
    command.send({ type: 'FAILED', error: 'The command could not be started: ENOENT', outputOffset: 0 });
    expect(command.phase()).toBe('ended');
    expect(command.effects.finish).toHaveBeenCalledTimes(1);
    expect(command.effects.signal).not.toHaveBeenCalled();
    expect(command.effects.kill).not.toHaveBeenCalled();
  });

  it('ignores a stop that arrives while it is reaping', () => {
    const command = phases();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    command.send({ type: 'EXITED', code: 0, signal: null });
    command.send({ type: 'STOP', reason: 'cancelled' });
    expect(command.phase()).toEqual({ reaping: 'terming' });
    expect(command.effects.signal).toHaveBeenCalledTimes(1);
    expect(command.stopBecause()).toBeNull();
    expect(command.effects.finish).not.toHaveBeenCalled();
  });

  it('waits for what a command left behind, and kills it after the grace period', () => {
    const command = phases();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    command.send({ type: 'EXITED', code: 0, signal: null });
    expect(command.phase()).toEqual({ reaping: 'terming' });
    command.clock.increment(OPTIONS.killGraceMs);
    expect(command.phase()).toEqual({ reaping: 'killing' });
    expect(command.effects.kill).toHaveBeenCalledTimes(1);
    expect(command.effects.finish).not.toHaveBeenCalled();

    command.send({ type: 'GROUP_GONE' });
    expect(command.phase()).toBe('ended');
    expect(command.leftBehind()).toBe(false);
    expect(command.effects.finish).toHaveBeenCalledTimes(1);
  });

  it('says so when what it left behind is still there after the kill', () => {
    const command = phases();
    command.send({ type: 'STARTED', pid: 4242, outputOffset: 0 });
    command.send({ type: 'EXITED', code: 0, signal: null });
    command.clock.increment(OPTIONS.killGraceMs);
    command.clock.increment(1999);
    expect(command.phase()).toEqual({ reaping: 'killing' });
    command.clock.increment(1);
    expect(command.phase()).toBe('ended');
    expect(command.leftBehind()).toBe(true);
    expect(command.effects.finish).toHaveBeenCalledTimes(1);
  });
});

// ───────────────────────── The author's workspace commands ─────────────────────────

/** A settings folder holding the given `config.json`. */
function settings(config: unknown): string {
  const dir = folder();
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}

const SETUP: WorkspaceScripts = { setup: { command: ['bun', 'install'], timeoutMinutes: 15 }, check: null };

describe('the workspace commands in the author’s settings', () => {
  it('reads a command written as a list or as an object, taking the default time limits', () => {
    const one = folder();
    const two = folder();
    const user = loadUserConfig(
      settings({
        workspaces: {
          [one]: { setup: ['bun', 'install'], check: { command: ['bun', 'run', 'test'], timeoutMinutes: 2.5 } },
          [two]: { setup: { command: ['bun', 'install'], timeoutMinutes: 1 }, check: ['bun', 'run', 'test'] },
        },
      })
    );
    expect(user.workspaces[one]).toEqual({
      setup: { command: ['bun', 'install'], timeoutMinutes: 15 },
      check: { command: ['bun', 'run', 'test'], timeoutMinutes: 2.5 },
    });
    expect(user.workspaces[two]).toEqual({
      setup: { command: ['bun', 'install'], timeoutMinutes: 1 },
      check: { command: ['bun', 'run', 'test'], timeoutMinutes: 30 },
    });
  });

  it('leaves out an entry that is not a workspace folder, and says why', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = loadUserConfig(settings({ workspaces: { 'relative/path': { setup: ['bun', 'install'] } } }));
    expect(user.workspaces).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0][0]);
    expect(said).toMatch(/^\[sakuban\] config\.json: "relative\/path"/);
    expect(said).toContain('workspace folder');
  });

  it('leaves out a command that could not be run, and keeps its valid sibling', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const folderRoot = folder();
    const broken = [
      ['-bun', 'install'], // the program must be named first
      [], // nothing to run
      ['bun', ''], // an empty argument
      ['bun', 'a\nb'], // a line break in an argument
      ['bun\0'], // a NUL in the program
      { command: ['bun', 'install'], timeoutMinutes: 0 },
      { command: ['bun', 'install'], timeoutMinutes: 'fifteen' },
      { command: ['bun', 'install'], timeoutMinutes: 100_000 }, // longer than a timer can wait
      { timeoutMinutes: 5 }, // no command at all
    ];
    for (const setup of broken) {
      const user = loadUserConfig(settings({ workspaces: { [folderRoot]: { setup, check: ['bun', 'run', 'test'] } } }));
      expect(user.workspaces[folderRoot], JSON.stringify(setup)).toEqual({
        setup: null,
        check: { command: ['bun', 'run', 'test'], timeoutMinutes: 30 },
      });
    }
    // One report for each broken command, each naming the workspace and what is wrong with it.
    expect(warn).toHaveBeenCalledTimes(broken.length);
    for (const call of warn.mock.calls) {
      const said = String(call[0]);
      expect(said).toMatch(/^\[sakuban\] config\.json: /);
      expect(said).toContain(JSON.stringify(folderRoot));
      expect(said).toContain('setup');
    }
  });

  it('expands a folder starting with ~/ to the author’s home', () => {
    const user = loadUserConfig(settings({ workspaces: { '~/code/my-project': { setup: ['bun', 'install'] } } }));
    expect(Object.keys(user.workspaces)).toEqual([resolve(join(homedir(), 'code/my-project'))]);
    expect(user.workspaces[resolve(join(homedir(), 'code/my-project'))]).toEqual(SETUP);
  });

  it('matches the folder as it really is on disk, through a link or another spelling of its name', () => {
    const base = folder();
    const real = join(base, 'my-project');
    mkdirSync(real);
    const link = join(base, 'link-to-project');
    symlinkSync(real, link);

    expect(scriptsFor(loadUserConfig(settings({ workspaces: { [link]: { setup: ['bun', 'install'] } } })), real)).toEqual(SETUP);
    expect(scriptsFor(loadUserConfig(settings({ workspaces: { [real]: { setup: ['bun', 'install'] } } })), link)).toEqual(SETUP);

    // On a disk that does not tell cases apart, either spelling names the same folder.
    mkdirSync(join(base, 'CaseProbe'));
    if (existsSync(join(base, 'caseprobe'))) {
      const shouted = join(base, 'MY-PROJECT');
      const user: UserConfig = loadUserConfig(settings({ workspaces: { [shouted]: { setup: ['bun', 'install'] } } }));
      expect(scriptsFor(user, real)).toEqual(SETUP);
    }
  });

  it('gives no commands when no entry matches the workspace', () => {
    const user = loadUserConfig(settings({ workspaces: { [folder()]: { setup: ['bun', 'install'] } } }));
    expect(scriptsFor(user, folder())).toEqual({ setup: null, check: null });
    expect(scriptsFor(loadUserConfig(settings({})), folder())).toEqual({ setup: null, check: null });
  });
});
