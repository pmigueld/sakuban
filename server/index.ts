import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp, errorHandler, type RouteModule } from './app.ts';
import { createContext, workspaceFor } from './context.ts';

/** Where Sakuban itself is installed. Not the same as the workspace being specified. */
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

async function loadModules(): Promise<RouteModule[]> {
  const modules: RouteModule[] = [];
  for (const file of ['runs/routes.ts', 'history.ts', 'branches.ts']) {
    if (!existsSync(join(appRoot, 'server', file))) continue;
    const loaded = (await import(`./${file}`)) as { register?: RouteModule };
    if (loaded.register) modules.push(loaded.register);
  }
  return modules;
}

/** The longest a stop waits for the run engine: a command's grace period, its kill, and some room. */
const SHUTDOWN_LIMIT_MS = 10_000;

/** Closes the run engine, when this build has one. */
async function closeRuns(ctx: ReturnType<typeof createContext>): Promise<void> {
  if (!existsSync(join(appRoot, 'server', 'runs/routes.ts'))) return;
  const { engineFor } = (await import('./runs/routes.ts')) as typeof import('./runs/routes.ts');
  await engineFor(ctx)?.close();
}

async function main(): Promise<void> {
  const built = existsSync(join(appRoot, 'dist', 'index.html'));
  // Without a build there is nothing to serve but the source, so fall back to development mode.
  const dev = process.argv.includes('--dev') || !built;
  const positional = process.argv.slice(2).find((arg, i, all) => !arg.startsWith('--') && !all[i - 1]?.match(/^--(root|port)$/));
  const root = option('--root') ?? positional ?? process.env.SAKUBAN_ROOT ?? process.cwd();
  const port = Number(option('--port') ?? process.env.SAKUBAN_PORT ?? process.env.PORT ?? 3000);

  // Agents run from the desktop app. A browser copy only reads runs unless it is asked to run them,
  // or is the development server, see spec/05-server.md#run-mode. The fallback to development mode
  // when no build exists is about serving the source, not about running agents.
  const runMode = process.argv.includes('--runs') || process.argv.includes('--dev') ? 'execute' : 'read-only';
  // A specification folder opens the project it belongs to, see `workspaceFor`.
  const ctx = createContext(workspaceFor(root), { runMode });
  const { app, close } = await createApp(ctx, await loadModules());
  const server = createServer(app);

  if (dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      root: appRoot,
      appType: 'spa',
      server: { middlewareMode: true, hmr: { server } },
    });
    app.use(vite.middlewares);
  } else {
    const dist = join(appRoot, 'dist');
    // The page can start agents, so it may only run its own script. Markdown never becomes HTML,
    // and this is the backstop if that ever fails.
    app.use((_req, res, next) => {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self'",
          "img-src 'self' data: https:",
          "connect-src 'self'",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-ancestors 'none'",
        ].join('; ')
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      next();
    });
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(join(dist, 'index.html')));
  }
  app.use(errorHandler);

  server.listen(port, '127.0.0.1', () => {
    const given = resolve(root);
    const stepped = given !== ctx.root ? `\n              (${given} is its specification folder)` : '';
    const runs = ctx.runMode === 'execute' ? 'started from this page' : 'shown only; agents run from the desktop app (or start with --runs)';
    console.log(`\n  策 Sakuban  http://localhost:${port}\n  workspace   ${ctx.root}${stepped}\n  spec        ${ctx.specDir}/\n  runs        ${runs}\n`);
  });

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    close();
    // A setup or check command stops with the server; the engine says when it is gone, which can
    // take its grace period. Agents carry on by themselves.
    void closeRuns(ctx).finally(() => server.close(() => process.exit(0)));
    server.closeAllConnections?.(); // the event stream never ends on its own
    setTimeout(() => process.exit(0), SHUTDOWN_LIMIT_MS).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(`\n  Sakuban could not start: ${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
});
