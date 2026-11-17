/**
 * Runs the workspace's setup and check commands in a run's worktree.
 *
 * A command is started as the leader of its own process group, with no shell, its output going to
 * a log file. Stopping it signals the whole group, so whatever it started goes with it, and kills
 * what is left after a grace period. Its result is only settled once the group is empty: a command
 * that exits by itself and leaves something running in the background is reaped the same way, so
 * whoever is told it ended can remove the worktree or use it again. It is not detached from the
 * server the way an agent is: a command still running when the server stops is stopped with it.
 */
import { spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { assertEvent, assign, createActor, fromCallback, setup } from 'xstate';
import type { ScriptResult } from '../../src/core/types.ts';
import type { ScriptConfig } from '../context.ts';
import { quietClock } from './lifecycle.ts';

export type ScriptStopReason = 'cancelled' | 'shutdown';

/** Why a running command is being stopped: the author asked, the server is going, or it ran too long. */
type StopBecause = ScriptStopReason | 'timeout';

/** How often a group that outlived its leader is asked whether anything is still in it. */
const GROUP_POLL_MS = 25;
/** How long a group that survived the kill gets before the result is settled without it. */
const LEFTOVER_WAIT_MS = 2_000;
/** What the result says when something started by the command could not be stopped. */
const LEFTOVER_ERROR = 'Some of what it started could not be stopped';

export interface ScriptOptions {
  config: ScriptConfig;
  /** The directory it runs in: the worktree's copy of the workspace folder. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Everything it prints, standard output and error together, is appended here. */
  logFile: string;
  /** Milliseconds between asking it to stop and killing what is left. */
  killGraceMs: number;
  /** Called once with the process group leader's pid as soon as the command is started. */
  onSpawn?: (pid: number) => void;
}

export interface ScriptHandle {
  /** The result so far: `finishedAt` is null until it has ended. */
  readonly started: ScriptResult;
  /**
   * Settles once it has ended and whatever it started is gone, however it ended; something that
   * cannot be stopped after being killed is given up on, and the result says so. Never rejects.
   */
  readonly done: Promise<ScriptResult>;
  /** Asks it and everything it started to stop. Does nothing once it has ended. */
  stop(reason: ScriptStopReason): void;
}

export interface ScriptContext {
  options: ScriptOptions;
  /** The process group leader. Null until it is started. */
  pid: number | null;
  /** Where in the log this command's own output begins: what was there before is not its tail. */
  outputOffset: number;
  /** Set once it is being stopped, and never changed after: a cancel does not relabel a timeout. */
  stopBecause: StopBecause | null;
  /** Set when it never started: why. */
  failure: string | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** Something it started was still there after being killed and waited for. */
  leftBehind: boolean;
}

export type ScriptEvent =
  | { type: 'STARTED'; pid: number; outputOffset: number }
  /** The command could not be started at all. */
  | { type: 'FAILED'; error: string; outputOffset: number }
  /** Its process is gone. */
  | { type: 'EXITED'; code: number | null; signal: NodeJS.Signals | null }
  /** Nothing the command started is left in its process group. */
  | { type: 'GROUP_GONE' }
  | { type: 'STOP'; reason: ScriptStopReason };

function cannotStart(error: unknown): string {
  return `The command could not be started: ${(error as Error).message}`;
}

/**
 * Starts the command and reports what happens to it. The listeners live as long as the machine is
 * in a phase where the process exists, and are dropped when it ends.
 */
const spawnScript = fromCallback<ScriptEvent, ScriptOptions>(({ input, sendBack }) => {
  let fd: number;
  try {
    fd = openSync(input.logFile, 'a');
  } catch (error) {
    sendBack({ type: 'FAILED', error: cannotStart(error), outputOffset: 0 });
    return;
  }
  let outputOffset = 0;
  try {
    writeSync(fd, `$ ${input.config.command.join(' ')}\n`);
    outputOffset = fstatSync(fd).size;
    const [program, ...args] = input.config.command;
    const child = spawn(program, args, { cwd: input.cwd, env: input.env, detached: true, stdio: ['ignore', fd, fd] });
    const onError = (error: Error) => sendBack({ type: 'FAILED', error: cannotStart(error), outputOffset });
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => sendBack({ type: 'EXITED', code, signal });
    child.on('error', onError);
    child.on('close', onClose);
    // A spawn that failed has no pid; the error event that follows says why.
    if (child.pid !== undefined) {
      try {
        input.onSpawn?.(child.pid);
      } catch {
        // Writing the pid down is the server's business; a failure there must not stop the command.
      }
      sendBack({ type: 'STARTED', pid: child.pid, outputOffset });
    }
    return () => {
      child.off('error', onError);
      child.off('close', onClose);
    };
  } catch (error) {
    sendBack({ type: 'FAILED', error: cannotStart(error), outputOffset });
  } finally {
    closeSync(fd);
  }
});

/** Whether anything is left in a command's process group. */
function groupAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // A process that may not be signalled is still there; anything else is a group that is gone.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Reports when nothing is left in the command's process group. It looks once as it starts, so a
 * command that left nothing behind settles at once rather than after a poll.
 */
const watchGroup = fromCallback<ScriptEvent, { pid: number | null }>(({ input, sendBack }) => {
  if (!groupAlive(input.pid)) {
    sendBack({ type: 'GROUP_GONE' });
    return;
  }
  const timer = setInterval(() => {
    if (!groupAlive(input.pid)) sendBack({ type: 'GROUP_GONE' });
  }, GROUP_POLL_MS);
  timer.unref();
  return () => clearInterval(timer);
});

/**
 * One command's life:
 *
 *   starting → running ──→ stopping
 *       │          │           │
 *       │          └───────────┴──→ reaping ──→ ended
 *       └── FAILED ─────────────────→ ended
 *
 *   reaping: terming ──→ killing
 *
 * A command is not finished when its own process is: whatever it left in its process group is
 * asked to stop and then killed, and `done` is settled only once the group is empty. A group that
 * is already empty ends it at once, so a plain command does not wait. The machine decides and
 * `startScript` does: signalling and killing the group, and settling the result, are actions it
 * provides; a watcher it invokes says when the group is gone. A stop in `starting` is remembered
 * for the moment the process is known; a stop that arrives while stopping, reaping, or after the
 * end makes no sense in that phase and so does nothing.
 */
export const scriptLifecycle = setup({
  types: {
    context: {} as ScriptContext,
    events: {} as ScriptEvent,
    input: {} as { options: ScriptOptions },
  },
  actors: { spawn: spawnScript, watchGroup },
  actions: {
    /** Asks the command and everything it started to stop. */
    signal: () => {},
    /** Kills what is left in its group after the grace period. */
    kill: () => {},
    /** Notes that something outlived the kill and the wait, so the result can say so. */
    leftBehind: assign({ leftBehind: true }),
    /** Settles `done` with the result, its tail read from the log. */
    finish: () => {},
    started: assign({
      pid: ({ event }) => {
        assertEvent(event, 'STARTED');
        return event.pid;
      },
      outputOffset: ({ event }) => {
        assertEvent(event, 'STARTED');
        return event.outputOffset;
      },
    }),
    exited: assign({
      exitCode: ({ event }) => {
        assertEvent(event, 'EXITED');
        return event.code;
      },
      signal: ({ event }) => {
        assertEvent(event, 'EXITED');
        return event.signal;
      },
    }),
    failed: assign({
      failure: ({ event }) => {
        assertEvent(event, 'FAILED');
        return event.error;
      },
      outputOffset: ({ event }) => {
        assertEvent(event, 'FAILED');
        return event.outputOffset;
      },
    }),
    stopBy: assign({
      stopBecause: ({ event }) => {
        assertEvent(event, 'STOP');
        return event.reason;
      },
    }),
    stopFor: assign({ stopBecause: (_, params: { reason: StopBecause }) => params.reason }),
  },
  guards: {
    stopAsked: ({ context }) => context.stopBecause !== null,
  },
  delays: {
    killGrace: ({ context }) => context.options.killGraceMs,
    timeLimit: ({ context }) => context.options.config.timeoutMinutes * 60_000,
    leftoverWait: LEFTOVER_WAIT_MS,
  },
}).createMachine({
  id: 'script',
  context: ({ input }) => ({
    options: input.options,
    pid: null,
    outputOffset: 0,
    stopBecause: null,
    failure: null,
    exitCode: null,
    signal: null,
    leftBehind: false,
  }),
  invoke: { src: 'spawn', input: ({ context }) => context.options },
  initial: 'starting',
  on: {
    EXITED: { target: '.reaping', actions: 'exited' },
  },
  states: {
    // Being started. A stop asked for before the process is known is kept for the moment it is.
    starting: {
      on: {
        STARTED: [
          { guard: 'stopAsked', target: 'stopping', actions: 'started' },
          { target: 'running', actions: 'started' },
        ],
        FAILED: { target: 'ended', actions: 'failed' },
        STOP: { actions: 'stopBy' },
      },
    },

    running: {
      after: {
        timeLimit: { target: 'stopping', actions: { type: 'stopFor', params: { reason: 'timeout' } } },
      },
      on: {
        STOP: { target: 'stopping', actions: 'stopBy' },
      },
    },

    // Asked to stop. What ignores the request is killed after the grace period.
    stopping: {
      entry: 'signal',
      after: {
        killGrace: { actions: 'kill' },
      },
    },

    // The leader is gone, however it ended. What it left behind is asked to stop, then killed,
    // and the end is recorded only once the group is empty.
    reaping: {
      invoke: { src: 'watchGroup', input: ({ context }) => ({ pid: context.pid }) },
      initial: 'terming',
      on: {
        GROUP_GONE: 'ended',
      },
      states: {
        terming: {
          entry: 'signal',
          after: {
            killGrace: 'killing',
          },
        },
        killing: {
          entry: 'kill',
          after: {
            // Something that survives a SIGKILL and this wait is not ours to wait for any longer.
            leftoverWait: { target: '#script.ended', actions: 'leftBehind' },
          },
        },
      },
    },

    ended: { type: 'final', entry: 'finish' },
  },
});

/** Why a command that ended was stopped, in the words the run shows. Null when it ended by itself. */
function stopMessage(because: StopBecause | null, timeoutMinutes: number): string | null {
  if (because === 'timeout') return `Stopped after ${timeoutMinutes} minutes`;
  if (because === 'cancelled') return 'Stopped';
  if (because === 'shutdown') return 'Sakuban stopped while it was running';
  return null;
}

/** Signals the command's whole process group, so whatever it started goes with it. */
function signalGroup(pid: number | null, signal: NodeJS.Signals): void {
  if (pid === null) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Kills what is left in the group. The group only: once its leader has been reaped its pid may
 * belong to something else.
 */
function killGroup(pid: number | null): void {
  if (pid === null) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Nothing is left in the group.
  }
}

/** The last lines the command printed: at most 40, and at most 4000 characters. */
function outputTail(file: string, offset: number): string {
  let end: number;
  try {
    end = statSync(file).size;
  } catch {
    return '';
  }
  // Reading the whole file would grow with every run; 40 lines live far inside the last 64 KiB.
  const start = Math.max(offset, end - 65_536);
  let text: string;
  try {
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.max(0, end - start));
      const read = readSync(fd, buffer, 0, buffer.length, start);
      text = buffer.subarray(0, read).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
  const lines = text.split(/\r?\n/);
  // The newline a last line ends with does not make an empty line after it.
  if (lines[lines.length - 1] === '') lines.pop();
  const tail = lines.slice(-40).join('\n');
  return tail.length > 4000 ? tail.slice(-4000) : tail;
}

/** Starts a command. Never throws: a command that cannot be started ends at once with `error` set. */
export function startScript(options: ScriptOptions): ScriptHandle {
  const result: ScriptResult = {
    command: [...options.config.command],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null,
    signal: null,
    passed: false,
    error: null,
    outputTail: '',
  };
  let settle!: (result: ScriptResult) => void;
  const done = new Promise<ScriptResult>((resolve) => {
    settle = resolve;
  });

  const actor = createActor(
    scriptLifecycle.provide({
      actions: {
        signal: ({ context }) => signalGroup(context.pid, 'SIGTERM'),
        kill: ({ context }) => killGroup(context.pid),
        // A new object: whoever holds `started` must not see it end before they are told it did.
        finish: ({ context }) => {
          // How the command itself ended decides its verdict; what it left behind is only news
          // when the command's own end says nothing.
          const stopped = context.failure ?? stopMessage(context.stopBecause, options.config.timeoutMinutes);
          settle({
            ...result,
            finishedAt: new Date().toISOString(),
            exitCode: context.exitCode,
            signal: context.signal,
            error: stopped ?? (context.leftBehind ? LEFTOVER_ERROR : null),
            passed: context.exitCode === 0 && stopped === null,
            outputTail: outputTail(options.logFile, context.outputOffset),
          });
        },
      },
    }),
    { input: { options }, clock: quietClock }
  );
  actor.start();

  return {
    started: { ...result, command: [...result.command] },
    done,
    stop(reason) {
      // Once it has ended there is nothing to stop, and a stopped actor would only complain.
      if (actor.getSnapshot().status === 'active') actor.send({ type: 'STOP', reason });
    },
  };
}
