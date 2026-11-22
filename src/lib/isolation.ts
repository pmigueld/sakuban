import type { IsolationMode, RunIsolation } from '../core';

export const ISOLATION_WORD: Record<IsolationMode, string> = {
  off: 'on your machine',
  container: 'tools in a container',
  sandbox: 'in a sandbox',
};

export const ISOLATION_EXPLAINED: Record<IsolationMode, string> = {
  off: 'The agent and its commands run on your machine, in the run’s worktree. The network is open.',
  container:
    'The agent runs on your machine. Its file and shell tools run in a Docker container holding a copy of the run’s work and nothing else of your machine, with no network.',
  sandbox:
    'The agent and its commands run in a Docker Sandbox: a virtual machine for each run, holding a copy of the run’s work. The network is blocked except what you allow.',
};

export function runIsolationMode(isolation: RunIsolation | null | undefined): IsolationMode {
  return isolation?.mode ?? 'off';
}

export function runIsolationName(isolation: RunIsolation | null | undefined): string | null {
  if (!isolation) return null;
  return isolation.mode === 'container' ? isolation.volume : isolation.sandbox;
}
