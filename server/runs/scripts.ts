/**
 * Runs the workspace's setup and check commands in a run's worktree.
 *
 * A command is started as the leader of its own process group, with no shell, its output going to
 * a log file. Stopping it signals the whole group, so whatever it started goes with it, and kills
 * what is left after a grace period. It is not detached from the server the way an agent is: a
 * command still running when the server stops is stopped with it.
 */
import type { ScriptResult } from '../../src/core/types.ts';
import type { ScriptConfig } from '../context.ts';

export type ScriptStopReason = 'cancelled' | 'shutdown';

export interface ScriptOptions {
  config: ScriptConfig;
  /** The directory it runs in: the worktree's copy of the workspace folder. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Everything it prints, standard output and error together, is appended here. */
  logFile: string;
  /** Milliseconds between asking it to stop and killing what is left. */
  killGraceMs: number;
}

export interface ScriptHandle {
  /** The result so far: `finishedAt` is null until it has ended. */
  readonly started: ScriptResult;
  /** Settles once it has ended, however it ended. Never rejects. */
  readonly done: Promise<ScriptResult>;
  /** Asks it and everything it started to stop. Does nothing once it has ended. */
  stop(reason: ScriptStopReason): void;
}

/** Starts a command. Never throws: a command that cannot be started ends at once with `error` set. */
export function startScript(_options: ScriptOptions): ScriptHandle {
  throw new Error('TODO(scripts coder): startScript is not written yet');
}
