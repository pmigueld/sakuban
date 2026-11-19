import type { Express } from 'express';
import { listAgents } from '../agents.ts';
import { route, type RouteModule } from '../app.ts';
import type { ServerContext } from '../context.ts';
import { createRunEngine, type EngineOptions, type RunEngine } from './engine.ts';

const engines = new WeakMap<ServerContext, RunEngine>();

/** The run engine registered for a workspace (tests use this to close it). */
export function engineFor(ctx: ServerContext): RunEngine | undefined {
  return engines.get(ctx);
}

export async function registerRuns(app: Express, ctx: ServerContext, options: EngineOptions = {}): Promise<RunEngine> {
  const engine = await createRunEngine(ctx, options);
  engines.set(ctx, engine);
  ctx.runsAvailability = () => engine.availability();
  ctx.onChapterRenamed = (from, to) => engine.renameChapter(from, to);

  app.get('/api/agents', route(() => listAgents(ctx)));
  app.get('/api/runs', route(() => engine.list()));
  app.post(
    '/api/runs',
    route(async (req) => ({ runs: await engine.start(req.body) }))
  );
  app.get('/api/runs/:id/context', route((req) => engine.context(req.params.id)));
  app.get('/api/runs/:id/events', route((req) => engine.events(req.params.id)));
  app.get(
    '/api/runs/:id/diff',
    route((req) => engine.diff(req.params.id, { path: req.query.path, scope: req.query.scope }))
  );
  app.post('/api/runs/:id/cancel', route((req) => engine.cancel(req.params.id)));
  app.post(
    '/api/runs/:id/continue',
    route(async (req) => ({ run: await engine.cont(req.params.id) }))
  );
  app.post(
    '/api/runs/:id/resume',
    route(async (req) => ({ run: await engine.resume(req.params.id) }))
  );
  app.post('/api/runs/:id/bring-out', route((req) => engine.bringOutAgain(req.params.id)));
  app.post('/api/runs/:id/verdict', route((req) => engine.setVerdict(req.params.id, req.body)));
  app.post('/api/runs/:id/apply', route((req) => engine.applyCode(req.params.id)));
  app.get('/api/runs/:id/proposals', route((req) => engine.proposals(req.params.id)));
  app.post('/api/runs/:id/proposals', route((req) => engine.decideProposal(req.params.id, req.body)));
  app.post('/api/runs/:id/remove-worktree', route((req) => engine.removeWorktree(req.params.id)));
  app.delete('/api/runs/:id', route((req) => engine.deleteRun(req.params.id)));
  app.get('/api/git/worktrees', route(() => engine.worktrees()));
  return engine;
}

export const register: RouteModule = async (app, ctx) => {
  await registerRuns(app, ctx);
};
