import { spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { assertEvent, assign, createActor, fromCallback, setup } from 'xstate';
import type { ScriptResult } from '../../src/core/types.ts';
import type { ScriptConfig } from '../context.ts';
import { quietClock } from './lifecycle.ts';

export type ScriptStopReason = 'cancelled' | 'shutdown';

type StopBecause = ScriptStopReason | 'timeout';

const GROUP_POLL_MS = 25;
const LEFTOVER_WAIT_MS = 2_000;
const LEFTOVER_ERROR = 'Some of what it started could not be stopped';

export interface ScriptOptions {
  config: ScriptConfig;
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  killGraceMs: number;
  onSpawn?: (pid: number) => void;
}

export interface ScriptHandle {
  readonly started: ScriptResult;
  readonly done: Promise<ScriptResult>;
  stop(reason: ScriptStopReason): void;
}

export interface ScriptContext {
  options: ScriptOptions;
  pid: number | null;
  outputOffset: number;
  stopBecause: StopBecause | null;
  failure: string | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  leftBehind: boolean;
}

export type ScriptEvent =
  | { type: 'STARTED'; pid: number; outputOffset: number }
  | { type: 'FAILED'; error: string; outputOffset: number }
  | { type: 'EXITED'; code: number | null; signal: NodeJS.Signals | null }
  | { type: 'GROUP_GONE' }
  | { type: 'STOP'; reason: ScriptStopReason };

function cannotStart(error: unknown): string {
  return `The command could not be started: ${(error as Error).message}`;
}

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
    if (child.pid !== undefined) {
      try {
        input.onSpawn?.(child.pid);
      } catch {}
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

function groupAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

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

export const scriptLifecycle = setup({
  types: {
    context: {} as ScriptContext,
    events: {} as ScriptEvent,
    input: {} as { options: ScriptOptions },
  },
  actors: { spawn: spawnScript, watchGroup },
  actions: {
    signal: () => {},
    kill: () => {},
    leftBehind: assign({ leftBehind: true }),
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
    firstStop: ({ context }) => context.stopBecause === null,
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
    starting: {
      on: {
        STARTED: [
          { guard: 'stopAsked', target: 'stopping', actions: 'started' },
          { target: 'running', actions: 'started' },
        ],
        FAILED: { target: 'ended', actions: 'failed' },
        STOP: { guard: 'firstStop', actions: 'stopBy' },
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

    stopping: {
      entry: 'signal',
      after: {
        killGrace: { actions: 'kill' },
      },
    },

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
            leftoverWait: { target: '#script.ended', actions: 'leftBehind' },
          },
        },
      },
    },

    ended: { type: 'final', entry: 'finish' },
  },
});

function stopMessage(because: StopBecause | null, timeoutMinutes: number): string | null {
  if (because === 'timeout') return `Stopped after ${timeoutMinutes} minutes`;
  if (because === 'cancelled') return 'Stopped';
  if (because === 'shutdown') return 'Sakuban stopped while it was running';
  return null;
}

function signalGroup(pid: number | null, signal: NodeJS.Signals): void {
  if (pid === null) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

function killGroup(pid: number | null): void {
  if (pid === null) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {}
}

function outputTail(file: string, offset: number): string {
  let end: number;
  try {
    end = statSync(file).size;
  } catch {
    return '';
  }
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
  if (lines[lines.length - 1] === '') lines.pop();
  const tail = lines.slice(-40).join('\n');
  return tail.length > 4000 ? tail.slice(-4000) : tail;
}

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
        finish: ({ context }) => {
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
      if (actor.getSnapshot().status === 'active') actor.send({ type: 'STOP', reason });
    },
  };
}
