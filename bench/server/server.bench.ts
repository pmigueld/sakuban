import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { bench, group } from 'mitata';
import { hashText } from '../../src/core/hash.ts';
import type { ServerEvent } from '../../src/core/types.ts';
import { createApp } from '../../server/app.ts';
import { createContext, type ServerContext } from '../../server/context.ts';
import { register as registerHistory, sectionHistory } from '../../server/history.ts';
import { createRunEngine, type RunEngine } from '../../server/runs/engine.ts';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { RunStore, newRunId } from '../../server/runs/store.ts';
import { createClaudeParser, firstLine, parseAll } from '../../server/runs/parsers.ts';
import { engineFor, register as registerRuns } from '../../server/runs/routes.ts';
import { watchSpec, type SpecWatcher } from '../../server/workspace.ts';
import type { TestWorkspace } from '../../server/test/helpers.ts';
import { measuredMs } from '../timing.ts';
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

export function registerServerBenchmarks(): void {
  for (const size of SIZES) {
    group(`start-up on the ${size} specification`, () => {
      bench('create the server and answer the first snapshot', async function* () {
        const ws = specWorkspace(size);
        try {
          yield measuredMs(async () => {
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
            return took;
          });
        } finally {
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`a chapter write on the ${size} specification`, () => {
      bench('save a chapter and wait for the event that announces it', async function* () {
        const ws = specWorkspace(size);
        const path = targetSpecPath(size);
        const content = ws.read(targetPath(size));
        let baseHash = hashText(content);
        let revision = 0;
        const served = await serve(ws);
        await (await fetch(`${served.base}/api/workspace`)).json();
        served.app.close();
        const response = await fetch(`${served.base}/api/events`);
        const stream = new EventStream(response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>);
        try {
          yield async () => {
            revision += 1;
            const pending = stream.nextFiles();
            const saved = await fetch(`${served.base}/api/files`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path, content: `${content}\n\nSaved revision ${revision}.\n`, baseHash }),
            });
            const body = (await saved.json()) as { file: { hash: string } };
            baseHash = body.file.hash;
            await pending;
          };
        } finally {
          await stream.close();
          await shutdown(served);
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`the watcher scan after an outside change on the ${size} specification`, () => {
      bench('scan the specification after a change made outside Sakuban', async function* () {
        const ws = specWorkspace(size);
        const path = targetPath(size);
        const content = ws.read(path);
        const ctx = createContext(ws.root, { home: ws.home });
        const watcher: SpecWatcher = await watchSpec(ctx);
        await watcher.open();
        watcher.close();
        let revision = 0;
        try {
          yield async () => {
            revision += 1;
            writeFileSync(join(ws.root, path), `${content}\n\nOutside revision ${revision}.\n`);
            await watcher.tick();
          };
        } finally {
          watcher.close();
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`the history of a section in the ${size} specification`, () => {
      bench('read the versions of a section', async function* () {
        const ws = specWorkspace(size);
        seedHistory(ws, size);
        const ctx = createContext(ws.root, { home: ws.home });
        try {
          yield async () => {
            await sectionHistory(ctx, targetRef(size));
          };
        } finally {
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`starting a batch of runs on the ${size} specification`, () => {
      bench('start twelve fake runs until each is running', async function* () {
        const ws = specWorkspace(size, { maxParallelRuns: 12 });
        const ctx = createContext(ws.root, { home: ws.home });
        const engine = await createRunEngine(ctx, { pollMs: 40, killGraceMs: 300 });
        try {
          yield measuredMs(async () => {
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
            return took;
          });
        } finally {
          await engine.close();
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`the runs list with 200 runs on disk beside the ${size} specification`, () => {
      bench('read the runs list', async function* () {
        const ws = specWorkspace(size);
        const ctx = fillRuns(ws, 200);
        const engine = await createRunEngine(ctx);
        try {
          yield () => {
            engine.list();
          };
        } finally {
          await engine.close();
          ws.cleanup();
        }
      });
    });
  }

  for (const size of SIZES) {
    group(`a run diff on the ${size} specification`, () => {
      bench('compute a run diff', async function* () {
        const ws = specWorkspace(size, { maxParallelRuns: 12 });
        const ctx = createContext(ws.root, { home: ws.home });
        const engine = await createRunEngine(ctx, { pollMs: 40, killGraceMs: 300 });
        try {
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
          const finishedRunId = run.id;
          yield async () => {
            await engine.diff(finishedRunId, {});
          };
        } finally {
          await engine.close();
          ws.cleanup();
        }
      });
    });
  }

  group('a run streaming a large output', () => {
    bench('live usage after each of 1,000 Claude messages', function* () {
      const lines = Array.from({ length: 1000 }, (_, id) =>
        JSON.stringify({ type: 'assistant', message: { id: String(id), usage: { input_tokens: id } } })
      );
      yield () => {
        const parser = createClaudeParser();
        for (const line of lines) {
          parser.feed(line);
          parser.usage();
        }
      };
    });

    bench('first line of 2 MiB', function* () {
      const output = ('x'.repeat(127) + '\n').repeat(16384);
      yield () => firstLine(output);
    });

    bench('next sequence after 10,000 events', function* () {
      const dir = mkdtempSync(join(tmpdir(), 'seq-'));
      const store = () => new RunStore(dir, { worktreeDir: dir, stateDir: dir });
      const id = newRunId();
      try {
        writeFileSync(store().paths(id).events, Array.from({ length: 10000 }, (_, seq) => JSON.stringify({ seq }) + '\n').join(''));
        yield () => store().nextSeq(id);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    bench('parse 10,000 lines of claude-stream-json', function* () {
      const claude = claudeLines(10_000).join('\n');
      yield () => {
        parseAll('claude-stream-json', claude);
      };
    });

    bench('parse 10,000 lines of pi-json', function* () {
      const pi = piLines(10_000).join('\n');
      yield () => {
        parseAll('pi-json', pi);
      };
    });

    bench('parse 10,000 lines of plain text', function* () {
      const text = textLines(10_000).join('\n');
      yield () => {
        parseAll('text', text);
      };
    });
  });
}

