import type { IsolationMode, RunIsolation } from '../core';

/** How each mode reads in a word, beside an agent or a run. */
export const ISOLATION_WORD: Record<IsolationMode, string> = {
  off: 'on your machine',
  container: 'tools in a container',
  sandbox: 'in a sandbox',
};

/** The longer account of each mode, shown on hover. Follows the isolation table in the specification. */
export const ISOLATION_EXPLAINED: Record<IsolationMode, string> = {
  off: 'The agent and its commands run on your machine, in the run’s worktree. The network is open.',
  container:
    'The agent runs on your machine. Its file and shell tools run in a Docker container holding a copy of the run’s work and nothing else of your machine, with no network.',
  sandbox:
    'The agent and its commands run in a Docker Sandbox: a virtual machine for each run, holding a copy of the run’s work. The network is blocked except what you allow.',
};

/** A run with no isolation recorded ran on the machine. */
export function runIsolationMode(isolation: RunIsolation | null | undefined): IsolationMode {
  return isolation?.mode ?? 'off';
}

/** The Docker volume or sandbox an isolated run lives in; null for a run on the machine. */
export function runIsolationName(isolation: RunIsolation | null | undefined): string | null {
  if (!isolation) return null;
  return isolation.mode === 'container' ? isolation.volume : isolation.sandbox;
}
