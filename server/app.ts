import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { ServerEvent, WorkspaceSnapshot } from '../src/core/types.ts';
import { HttpError, type ServerContext } from './context.ts';
import { getGitState } from './git.ts';
import {
  deleteSpecFile,
  listSpecFiles,
  renameSpecFile,
  watchSpec,
  writeSpecFile,
  type SpecWatcher,
} from './workspace.ts';
import { specChange } from './workspace.ts';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function hostName(header: string): string {
  const value = header.trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0];
}

/**
 * The server can write files and start processes, so it only answers its own page.
 * - `Host` must be a loopback name: stops DNS rebinding.
 * - `Origin`, when sent, must be this server: stops other sites from calling the API.
 * - Mutations must be JSON: a cross-site form cannot produce that without a preflight we never grant.
 */
export function guard(req: Request, res: Response, next: NextFunction): void {
  const host = req.headers.host ?? '';
  if (!LOOPBACK_HOSTS.has(hostName(host))) {
    res.status(403).json({ error: 'Sakuban only answers requests addressed to this machine' });
    return;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = '';
    }
    if (originHost !== host.toLowerCase()) {
      res.status(403).json({ error: 'Cross-origin requests are not allowed' });
      return;
    }
  }
  if (req.path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'Requests that change anything must be application/json' });
      return;
    }
  }
  next();
}

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;

/** Wraps an async handler: the returned value is sent as JSON, thrown HttpErrors become responses. */
export function route(handler: Handler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve()
      .then(() => handler(req, res))
      .then((body) => {
        if (!res.headersSent) res.json(body ?? { ok: true });
      })
      .catch(next);
  };
}

export function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  if (error instanceof HttpError) {
    res.status(error.status).json(error.body ?? { error: error.message });
    return;
  }
  const status = (error as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  console.error('[sakuban]', error);
  res.status(500).json({ error: error instanceof Error ? error.message : 'Unexpected error' });
}

export interface SakubanApp {
  app: Express;
  watcher: SpecWatcher;
  close(): void;
}

/** Registers further API routes (runs, history). Called before the error handler is installed. */
export type RouteModule = (app: Express, ctx: ServerContext, helpers: { watcher: SpecWatcher }) => void | Promise<void>;

export async function createApp(ctx: ServerContext, modules: RouteModule[] = []): Promise<SakubanApp> {
  const app = express();
  app.disable('x-powered-by');
  app.use(guard);
  app.use('/api', express.json({ limit: '16mb' }));

  const watcher = await watchSpec(ctx, () => getGitState(ctx));

  // Changes to the specification folder take turns, see `specChange`.
  const change = (handler: Handler) => route((req, res) => specChange(ctx, async () => handler(req, res)));

  app.get(
    '/api/workspace',
    route(async (): Promise<WorkspaceSnapshot> => {
      const [files, git] = await Promise.all([listSpecFiles(ctx), getGitState(ctx)]);
      const runs = await ctx.runsAvailability();
      return { name: ctx.name, root: ctx.root, specDir: ctx.specDir, git, files, runs };
    })
  );

  app.put(
    '/api/files',
    change(async (req) => {
      const { path, content, baseHash } = req.body ?? {};
      const file = await writeSpecFile(ctx, path, content, baseHash ?? null);
      await watcher.flush();
      return { file };
    })
  );

  app.post(
    '/api/files/rename',
    change(async (req) => {
      const { from, to } = req.body ?? {};
      const file = await renameSpecFile(ctx, from, to);
      await ctx.onChapterRenamed(String(from), file.path);
      await watcher.flush();
      return { file };
    })
  );

  app.delete(
    '/api/files',
    change(async (req) => {
      const { path, baseHash } = req.body ?? {};
      await deleteSpecFile(ctx, path, baseHash);
      await watcher.flush();
      return { ok: true };
    })
  );

  app.get('/api/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event: ServerEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    send({ type: 'hello' });
    const unsubscribe = ctx.bus.subscribe(send);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  for (const register of modules) await register(app, ctx, { watcher });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'No such API route' });
  });
  app.use(errorHandler);

  return { app, watcher, close: () => watcher.close() };
}
