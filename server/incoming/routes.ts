import type { SpecFileData } from '../../src/core/types.ts';
import { route, type RouteModule } from '../app.ts';
import { listSpecFiles } from '../workspace.ts';
import { decideIncoming, listIncoming } from './queue.ts';

function texts(files: SpecFileData[]): (path: string) => string | null {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  return (path) => byPath.get(path) ?? null;
}

export const register: RouteModule = (app, ctx) => {
  app.get(
    '/api/incoming',
    route(async () => listIncoming(ctx, texts(await listSpecFiles(ctx))))
  );
  app.post(
    '/api/incoming/:id/proposals',
    route(async (req) => decideIncoming(ctx, req.params.id, req.body, texts(await listSpecFiles(ctx))))
  );
};
