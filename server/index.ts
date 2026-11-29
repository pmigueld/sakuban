import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp, errorHandler, type RouteModule } from './app.ts';
import { createContext, workspaceFor } from './context.ts';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

async function loadModules(): Promise<RouteModule[]> {
  const modules: RouteModule[] = [];
  for (const file of ['runs/routes.ts', 'history.ts', 'incoming/routes.ts']) {
    if (!existsSync(join(appRoot, 'server', file))) continue;
    const loaded = (await import(`./${file}`)) as { register?: RouteModule };
    if (loaded.register) modules.push(loaded.register);
  }
  return modules;
}

const SHUTDOWN_LIMIT_MS = 10_000;

async function closeRuns(ctx: ReturnType<typeof createContext>): Promise<void> {
  if (!existsSync(join(appRoot, 'server', 'runs/routes.ts'))) return;
  const { engineFor } = (await import('./runs/routes.ts')) as typeof import('./runs/routes.ts');
  await engineFor(ctx)?.close();
}

async function main(): Promise<void> {
  const built = existsSync(join(appRoot, 'dist', 'index.html'));
  const dev = process.argv.includes('--dev') || !built;
  const positional = process.argv.slice(2).find((arg, i, all) => !arg.startsWith('--') && !all[i - 1]?.match(/^--(root|port)$/));
  const root = option('--root') ?? positional ?? process.env.SAKUBAN_ROOT ?? process.cwd();
  const port = Number(option('--port') ?? process.env.SAKUBAN_PORT ?? process.env.PORT ?? 3000);

  const runMode = process.argv.includes('--runs') || process.argv.includes('--dev') ? 'execute' : 'read-only';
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
    void closeRuns(ctx).finally(() => server.close(() => process.exit(0)));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), SHUTDOWN_LIMIT_MS).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(`\n  Sakuban could not start: ${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
});
