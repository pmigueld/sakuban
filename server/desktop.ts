/**
 * The desktop app's helper: the same local server, started and owned by the desktop shell.
 *
 *   sakuban-helper serve --root <folder> [--socket <path>]
 *   sakuban-helper --agent-wrapper <exit-file> <program> [args...]
 *   sakuban-helper context [ref] [--chain] [--root <folder>]
 *
 * It differs from `server/index.ts` in who may reach it and in what it serves:
 * - It serves the API only. The interface is packaged inside the shell, so there is no page to
 *   serve and no development server to fall back to.
 * - It listens on a socket file the shell names, in a folder only the author can enter, not on a
 *   network port. Where socket files are not available (Windows) it listens on a loopback port the
 *   system picks.
 * - Every request must carry a secret the shell makes up for this launch and writes to standard
 *   input, so it is never in a file, an argument or the environment that agents inherit.
 * - It stops when standard input closes, which is how it learns the shell is gone. Agents keep
 *   running, as they do when any Sakuban server stops, see spec/03-execution.md.
 *
 * It is compiled to a single executable. With no script on disk beside it, it also plays the agent
 * wrapper when started with `--agent-wrapper`.
 */
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { createApp, errorHandler, type RouteModule } from './app.ts';
import { register as branches } from './branches.ts';
import { createContext, workspaceFor } from './context.ts';
import { register as history } from './history.ts';
import { engineFor, registerRuns } from './runs/routes.ts';
import { runWrapper } from './runs/wrapper-core.mjs';
import { contextCommandMain } from './cli.ts';

export const WRAPPER_FLAG = '--agent-wrapper';
const SECRET_MIN_LENGTH = 32;
const SECRET_WAIT_MS = 10_000;

type Endpoint = { kind: 'unix'; path: string } | { kind: 'tcp'; port: number };

/** One line of JSON on standard output: the only thing the shell parses. */
function report(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ sakuban: 'helper', ...message })}\n`);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

/**
 * Reads the secret: the first line on standard input. Resolves with the text before the line break;
 * whatever follows it is ignored, the stream only matters afterwards for when it ends.
 */
function readSecret(): Promise<string> {
  return new Promise((done, fail) => {
    let buffered = '';
    const timer = setTimeout(() => fail(new Error('No secret arrived on standard input')), SECRET_WAIT_MS);
    const onData = (chunk: Buffer | string) => {
      buffered += chunk.toString();
      const end = buffered.indexOf('\n');
      if (end === -1) {
        if (buffered.length > 4096) finish(() => fail(new Error('The secret on standard input is too long')));
        return;
      }
      finish(() => done(buffered.slice(0, end).trim()));
    };
    const onEnd = () => finish(() => fail(new Error('Standard input closed before a secret arrived')));
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      settle();
    };
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
  });
}

/**
 * How the engine starts the agent wrapper. Run from source there is a `wrapper.mjs` beside this
 * file and the engine's default applies. Compiled, there is not: the executable names itself.
 */
function wrapperCommand(): string[] | undefined {
  return existsSync(resolve(import.meta.dirname, 'runs', 'wrapper.mjs')) ? undefined : [process.execPath, WRAPPER_FLAG];
}

function listen(server: Server, socket: string | undefined): Promise<Endpoint> {
  return new Promise((done, fail) => {
    server.once('error', fail);
    if (socket) {
      rmSync(socket, { force: true }); // left by a helper that did not get to remove it
      server.listen(socket, () => {
        // The folder already keeps everyone else out; this is the same rule on the file itself.
        chmodSync(socket, 0o600);
        done({ kind: 'unix', path: socket });
      });
    } else {
      server.listen(0, '127.0.0.1', () => done({ kind: 'tcp', port: (server.address() as AddressInfo).port }));
    }
  });
}

/**
 * Watches for the shell going away. The shell holds the other end of standard input for as long as
 * it lives, and a stream says that it has ended only once, so this starts listening before anything
 * else does and remembers the answer: the shell may go while the helper is still starting.
 */
function watchShell(): { gone(): boolean; then(action: () => void): void } {
  let gone = false;
  let action: (() => void) | null = null;
  const lost = () => {
    if (gone) return;
    gone = true;
    action?.();
  };
  process.stdin.on('end', lost);
  process.stdin.on('close', lost);
  process.stdin.on('error', lost);
  return {
    gone: () => gone,
    then(next) {
      action = next;
      if (gone) next();
    },
  };
}

async function serve(args: string[]): Promise<void> {
  const root = option(args, '--root');
  const socket = option(args, '--socket');
  if (!root) throw new Error('serve needs --root <folder>');

  const shell = watchShell();
  const secret = await readSecret();
  if (secret.length < SECRET_MIN_LENGTH) throw new Error('The secret on standard input is too short');
  process.stdin.resume(); // keep reading, so the end of the stream is seen when it comes

  // A specification folder opens the project it belongs to, see `workspaceFor`.
  const ctx = createContext(workspaceFor(root));
  const runs: RouteModule = async (app, context) => {
    await registerRuns(app, context, { wrapper: wrapperCommand() });
  };
  const { app, close } = await createApp(ctx, [runs, history, branches], { token: secret });
  // Nothing but the API lives here: no page, no files, no development server.
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler);
  const server = createServer(app);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    close();
    const exit = () => {
      if (socket) rmSync(socket, { force: true });
      process.exit(0);
    };
    // A setup or check command stops with the helper; the engine says when it is gone, which can
    // take its grace period. Agents carry on by themselves.
    void (engineFor(ctx)?.close() ?? Promise.resolve()).finally(() => server.close(exit));
    server.closeAllConnections?.(); // the event stream never ends on its own
    setTimeout(exit, 10_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Stops now if the shell went away while the workspace was being opened, and later when it does.
  shell.then(shutdown);
  if (stopping) return;

  const endpoint = await listen(server, socket);
  report({ event: 'ready', endpoint, pid: process.pid, root: ctx.root, name: ctx.name });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === WRAPPER_FLAG) {
    runWrapper(args.slice(1));
    return;
  }
  // The same compiler a run uses, for an agent in a chat harness: prints and exits, no server.
  if (args[0] === 'context') {
    contextCommandMain(args.slice(1));
    return;
  }
  if (args[0] !== 'serve') {
    process.stderr.write('usage: sakuban-helper serve --root <folder> [--socket <path>]\n       sakuban-helper context [ref] [--chain] [--root <folder>]\n');
    process.exit(2);
  }
  try {
    await serve(args.slice(1));
  } catch (error) {
    report({ event: 'error', message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  }
}

void main();
