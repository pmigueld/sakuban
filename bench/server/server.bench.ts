// @vitest-environment node
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { hashText } from '../../src/core/hash.ts';
import type { ServerEvent } from '../../src/core/types.ts';
import { createApp } from '../../server/app.ts';
import { createContext, type ServerContext } from '../../server/context.ts';
import { register as registerHistory, sectionHistory } from '../../server/history.ts';
import { createRunEngine, type RunEngine } from '../../server/runs/engine.ts';
import { parseAll } from '../../server/runs/parsers.ts';
import { engineFor, register as registerRuns } from '../../server/runs/routes.ts';
import { watchSpec, type SpecWatcher } from '../../server/workspace.ts';
import type { TestWorkspace } from '../../server/test/helpers.ts';
import {
  claudeLines,
  fillRuns,
  piLines,
  seedHistory,
  SIZES,
  specWorkspace,
  targetPath,
  targetRef,
  targetSpecPath,
  textLines,
  waitUntil,
} from './fixtures.ts';

interface Served {
  ctx: ServerContext;
  app: Awaited<ReturnType<typeof createApp>>;
  engine: RunEngine | undefined;
  server: Server;
  base: string;
}

async function serve(ws: TestWorkspace): Promise<Served> {
  const ctx = createContext(ws.root, { home: ws.home });
  const app = await createApp(ctx, [registerRuns, registerHistory]);
  const engine = engineFor(ctx);
  const server = createServer(app.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { ctx, app, engine, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function shutdown(served: Served): Promise<void> {
  served.app.close();
  await served.engine?.close();
  await new Promise<void>((resolve) => {
    served.server.closeAllConnections?.();
    served.server.close(() => resolve());
  });
}

class EventStream {
  private buffer = '';
  private events: ServerEvent[] = [];
  private waiters: Array<() => boolean> = [];

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {
    void this.pump();
  }

  private async pump(): Promise<void> {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await this.reader.read();
      if (done) return;
      this.buffer += decoder.decode(value, { stream: true });
      for (let index = this.buffer.indexOf('\n\n'); index !== -1; index = this.buffer.indexOf('\n\n')) {
        const frame = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 2);
        const line = frame.split('\n').find((part) => part.startsWith('data: '));
        if (!line) continue;
        this.events.push(JSON.parse(line.slice(6)) as ServerEvent);
        this.waiters = this.waiters.filter((waiter) => !waiter());
      }
    }
  }

  nextFiles(): Promise<void> {
    return new Promise((resolve) => {
      const take = () => {
        const index = this.events.findIndex((event) => event.type === 'files');
        if (index === -1) return false;
        this.events.splice(0, index + 1);
        resolve();
        return true;
      };
      if (!take()) this.waiters.push(take);
    });
  }

  close(): Promise<void> {
    return this.reader.cancel().then(
      () => undefined,
      () => undefined
    );
  }
}

for (const size of SIZES) {
  describe(`start-up on the ${size} specification`, () => {
    let ws: TestWorkspace;

    beforeAll(() => {
      ws = specWorkspace(size);
    });

    afterAll(() => {
      ws.cleanup();
    });

    test('create the server and answer the first snapshot', { timeout: 300_000 }, async ({ bench }) => {
      await bench('create the server and answer the first snapshot', async () => {
        const started = performance.now();
        const ctx = createContext(ws.root, { home: ws.home });
        const app = await createApp(ctx, [registerRuns, registerHistory]);
        const engine = engineFor(ctx);
        const server = createServer(app.app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        await (await fetch(`${base}/api/workspace`)).json();
        await (await fetch(`${base}/api/runs`)).json();
        const took = performance.now() - started;
        app.close();
        await engine?.close();
        await new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        });
        return { overriddenDuration: took };
      }).run({ iterations: 5, time: 0, warmupIterations: 1, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`a chapter write on the ${size} specification`, () => {
    let ws: TestWorkspace;
    let served: Served;
    let stream: EventStream;
    const path = targetSpecPath(size);
    let content = '';
    let baseHash = '';
    let revision = 0;

    beforeAll(async () => {
      ws = specWorkspace(size);
      content = ws.read(targetPath(size));
      baseHash = hashText(content);
      served = await serve(ws);
      await (await fetch(`${served.base}/api/workspace`)).json();
      served.app.close();
      const response = await fetch(`${served.base}/api/events`);
      stream = new EventStream(response.body!.getReader());
    });

    afterAll(async () => {
      await stream.close();
      await shutdown(served);
      ws.cleanup();
    });

    test('save a chapter and wait for the event that announces it', { timeout: 300_000 }, async ({ bench }) => {
      await bench('save a chapter and wait for the event that announces it', async () => {
        revision += 1;
        const pending = stream.nextFiles();
        const response = await fetch(`${served.base}/api/files`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content: `${content}\n\nSaved revision ${revision}.\n`, baseHash }),
        });
        const body = (await response.json()) as { file: { hash: string } };
        baseHash = body.file.hash;
        await pending;
      }).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`the watcher scan after an outside change on the ${size} specification`, () => {
    let ws: TestWorkspace;
    let ctx: ServerContext;
    let watcher: SpecWatcher;
    const path = targetPath(size);
    let content = '';
    let revision = 0;

    beforeAll(async () => {
      ws = specWorkspace(size);
      content = ws.read(path);
      ctx = createContext(ws.root, { home: ws.home });
      watcher = await watchSpec(ctx);
      await watcher.open();
      watcher.close();
    });

    afterAll(() => {
      watcher.close();
      ws.cleanup();
    });

    test('scan the specification after a change made outside Sakuban', { timeout: 300_000 }, async ({ bench }) => {
      await bench('scan the specification after a change made outside Sakuban', async () => {
        revision += 1;
        writeFileSync(join(ws.root, path), `${content}\n\nOutside revision ${revision}.\n`);
        await watcher.tick();
      }).run({ iterations: 10, time: 0, warmupIterations: 2, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`the history of a section in the ${size} specification`, () => {
    let ws: TestWorkspace;
    let ctx: ServerContext;

    beforeAll(() => {
      ws = specWorkspace(size);
      seedHistory(ws, size);
      ctx = createContext(ws.root, { home: ws.home });
    });

    afterAll(() => {
      ws.cleanup();
    });

    test('read the versions of a section', { timeout: 300_000 }, async ({ bench }) => {
      await bench('read the versions of a section', async () => {
        await sectionHistory(ctx, targetRef(size));
      }).run({ iterations: 5, time: 0, warmupIterations: 1, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`starting a batch of runs on the ${size} specification`, () => {
    let ws: TestWorkspace;
    let ctx: ServerContext;
    let engine: RunEngine;

    beforeAll(async () => {
      ws = specWorkspace(size, { maxParallelRuns: 12 });
      ctx = createContext(ws.root, { home: ws.home });
      engine = await createRunEngine(ctx, { pollMs: 40, killGraceMs: 300 });
    });

    afterAll(async () => {
      await engine.close();
      ws.cleanup();
    });

    test('start twelve fake runs until each is running', { timeout: 300_000 }, async ({ bench }) => {
      await bench('start twelve fake runs until each is running', async () => {
        const started = performance.now();
        const runs = await engine.start({
          sectionRef: targetRef(size),
          scope: 'slice',
          targets: Array.from({ length: 12 }, () => ({ agentId: 'fake', model: 'sleep' })),
        });
        await waitUntil(() => runs.every((run) => engine.store.get(run.id)?.status === 'running'), 'every run to be running');
        const took = performance.now() - started;
        for (const run of runs) await engine.cancel(run.id).catch(() => undefined);
        for (const run of runs) await engine.deleteRun(run.id).catch(() => undefined);
        return { overriddenDuration: took };
      }).run({ iterations: 3, time: 0, warmupIterations: 1, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`the runs list with 200 runs on disk beside the ${size} specification`, () => {
    let ws: TestWorkspace;
    let ctx: ServerContext;
    let engine: RunEngine;

    beforeAll(async () => {
      ws = specWorkspace(size);
      ctx = fillRuns(ws, 200);
      engine = await createRunEngine(ctx);
    });

    afterAll(async () => {
      await engine.close();
      ws.cleanup();
    });

    test('read the runs list', { timeout: 300_000 }, async ({ bench }) => {
      await bench('read the runs list', () => {
        engine.list();
      }).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
    });
  });
}

for (const size of SIZES) {
  describe(`a run diff on the ${size} specification`, () => {
    let ws: TestWorkspace;
    let ctx: ServerContext;
    let engine: RunEngine;
    let finishedRunId = '';

    beforeAll(async () => {
      ws = specWorkspace(size, { maxParallelRuns: 12 });
      ctx = createContext(ws.root, { home: ws.home });
      engine = await createRunEngine(ctx, { pollMs: 40, killGraceMs: 300 });
      const [run] = await engine.start({
        sectionRef: targetRef(size),
        scope: 'slice',
        targets: [{ agentId: 'fake', model: 'ok' }],
      });
      await waitUntil(() => {
        const status = engine.store.get(run.id)?.status;
        return status !== undefined && status !== 'queued' && status !== 'running';
      }, 'the run to finish');
      if (engine.store.get(run.id)?.status !== 'succeeded') throw new Error(`the fake run ended ${engine.store.get(run.id)?.status}`);
      finishedRunId = run.id;
    });

    afterAll(async () => {
      await engine.close();
      ws.cleanup();
    });

    test('compute a run diff', { timeout: 300_000 }, async ({ bench }) => {
      await bench('compute a run diff', async () => {
        await engine.diff(finishedRunId, {});
      }).run({ iterations: 10, time: 0, warmupIterations: 2, warmupTime: 0 });
    });
  });
}

describe('a run streaming a large output', () => {
  const claude = claudeLines(10_000).join('\n');
  const pi = piLines(10_000).join('\n');
  const text = textLines(10_000).join('\n');

  test('parse 10,000 lines of claude-stream-json', { timeout: 300_000 }, async ({ bench }) => {
    await bench('parse 10,000 lines of claude-stream-json', () => {
      parseAll('claude-stream-json', claude);
    }).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
  });

  test('parse 10,000 lines of pi-json', { timeout: 300_000 }, async ({ bench }) => {
    await bench('parse 10,000 lines of pi-json', () => {
      parseAll('pi-json', pi);
    }).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
  });

  test('parse 10,000 lines of plain text', { timeout: 300_000 }, async ({ bench }) => {
    await bench('parse 10,000 lines of plain text', () => {
      parseAll('text', text);
    }).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
  });
});
