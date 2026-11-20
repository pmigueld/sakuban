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

function report(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ sakuban: 'helper', ...message })}\n`);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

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

function wrapperCommand(): string[] | undefined {
  return existsSync(resolve(import.meta.dirname, 'runs', 'wrapper.mjs')) ? undefined : [process.execPath, WRAPPER_FLAG];
}

function listen(server: Server, socket: string | undefined): Promise<Endpoint> {
  return new Promise((done, fail) => {
    server.once('error', fail);
    if (socket) {
      rmSync(socket, { force: true });
      server.listen(socket, () => {
        chmodSync(socket, 0o600);
        done({ kind: 'unix', path: socket });
      });
    } else {
      server.listen(0, '127.0.0.1', () => done({ kind: 'tcp', port: (server.address() as AddressInfo).port }));
    }
  });
}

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
  process.stdin.resume();

  const ctx = createContext(workspaceFor(root));
  const runs: RouteModule = async (app, context) => {
    await registerRuns(app, context, { wrapper: wrapperCommand() });
  };
  const { app, close } = await createApp(ctx, [runs, history, branches], { token: secret });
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
    void (engineFor(ctx)?.close() ?? Promise.resolve()).finally(() => server.close(exit));
    server.closeAllConnections?.();
    setTimeout(exit, 10_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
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
