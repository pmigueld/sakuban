/**
 * Whether a run's isolation can be used on this machine now, and where its programs are, see
 * spec/03-execution.md#isolation. This only asks. Making and removing containers and sandboxes is
 * the run engine's work, in `runs/places.ts`.
 */
import { execFile } from 'node:child_process';
import type { IsolationMode } from '../src/core/types.ts';
import { findExecutable } from './agents.ts';
import type { ServerContext } from './context.ts';

const ISOLATION_MODES: readonly IsolationMode[] = ['off', 'container', 'sandbox'];

export function isIsolationMode(value: unknown): value is IsolationMode {
  return typeof value === 'string' && (ISOLATION_MODES as readonly string[]).includes(value);
}

/** The docker program: the author's absolute path, or the one on PATH. */
export function dockerProgram(ctx: ServerContext): string | null {
  return ctx.user.container.docker ?? findExecutable('docker');
}

/** The Docker Sandboxes program: the author's absolute path, or the one on PATH. */
export function sbxProgram(ctx: ServerContext): string | null {
  return ctx.user.sandbox.sbx ?? findExecutable('sbx');
}

/** Runs a program and answers whether it exited cleanly, with its first line of error output. */
function probe(file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, _stdout, stderr) => {
      const line = String(stderr ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean);
      resolve({ ok: !error, message: line ?? (error ? error.message : '') });
    });
    child.stdin?.end();
  });
}

const READY_TTL_MS = 30_000;
const readyCache = new Map<string, { at: number; value: Promise<string | null> }>();

function cached(key: string, work: () => Promise<string | null>): Promise<string | null> {
  const hit = readyCache.get(key);
  if (hit && Date.now() - hit.at < READY_TTL_MS) return hit.value;
  const value = work();
  readyCache.set(key, { at: Date.now(), value });
  value.catch(() => readyCache.delete(key));
  return value;
}

/** Forgets what was found, so the next question asks again (after a run found Docker gone, say). */
export function forgetIsolationReadiness(): void {
  readyCache.clear();
}

/**
 * Why runs cannot use `mode` on this machine now, in the author's words, or null when they can.
 * The answer is kept for a short while: it is asked for every agent each time the list is read.
 */
export function isolationProblem(ctx: ServerContext, mode: IsolationMode): Promise<string | null> {
  if (mode === 'off') return Promise.resolve(null);
  if (mode === 'container') {
    const docker = dockerProgram(ctx);
    if (!docker) {
      return Promise.resolve(
        'Its tools run in a Docker container, and `docker` was not found. Install Docker Desktop, or name the program as `container.docker` in your Sakuban settings.'
      );
    }
    return cached(`container\0${docker}`, async () => {
      const answer = await probe(docker, ['version', '--format', '{{.Server.Version}}'], 10_000);
      return answer.ok ? null : `Docker is not running, so its tools have nowhere to run. Start Docker Desktop.${answer.message ? ` (${answer.message})` : ''}`;
    });
  }
  const sbx = sbxProgram(ctx);
  if (!sbx) {
    return Promise.resolve(
      'It runs in a Docker Sandbox, and `sbx` was not found. Install Docker Sandboxes (https://docs.docker.com/ai/sandboxes/), or name the program as `sandbox.sbx` in your Sakuban settings.'
    );
  }
  return cached(`sandbox\0${sbx}`, async () => {
    const answer = await probe(sbx, ['ls', '--json'], 15_000);
    return answer.ok ? null : `The sandbox tool is not ready${answer.message ? `: ${answer.message}` : ''}. Run \`sbx login\` in a terminal.`;
  });
}
