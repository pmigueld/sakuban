// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerEvent, SpecFileData } from '../../../src/core/types.ts';
import { hashText } from '../../../src/core/hash.ts';
import { HttpError, type ServerContext } from '../../context.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';
import { specChange, watchSpec, writeSpecFile, type SpecWatcher } from '../../workspace.ts';
import { serial } from '../../serial.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

function shuffled(count: number, seed: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  let state = seed >>> 0;
  for (let i = order.length - 1; i > 0; i--) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

let key = 0;

describe('tasks under one key', () => {
  it('take turns and start in the order they were queued, whatever order their work finishes in', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 2, maxLength: 5 }),
        fc.nat(),
        async (lengths, seed) => {
          const name = `key-${++key}`;
          const gates = lengths.map(() => deferred());
          const log: string[] = [];
          let active = 0;
          let peak = 0;
          let started = 0;
          const tasks = lengths.map((ms, i) =>
            serial(name, async () => {
              started += 1;
              log.push(`start ${i}`);
              active += 1;
              peak = Math.max(peak, active);
              await gates[i].promise;
              active -= 1;
              log.push(`end ${i} ${ms}`);
              return i;
            })
          );
          for (let i = 0; i < 3; i++) await Promise.resolve();
          for (const i of shuffled(lengths.length, seed)) {
            gates[i].resolve();
            for (let turn = 0; turn < 3; turn++) await Promise.resolve();
          }
          const results = await Promise.all(tasks);
          const startOrder = log.filter((line) => line.startsWith('start')).map((line) => Number(line.slice(6)));
          return (
            peak === 1 &&
            started === lengths.length &&
            startOrder.join(',') === lengths.map((_, i) => i).join(',') &&
            results.join(',') === lengths.map((_, i) => i).join(',')
          );
        }
      ),
      { numRuns: 20 }
    );
  });

  it('reject only their own promise, and the tasks asked after them still run in turn', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 2, maxLength: 5 }), async (failures) => {
        const name = `key-${++key}`;
        const log: string[] = [];
        const tasks = failures.map((fails, i) =>
          serial(name, async () => {
            log.push(`start ${i}`);
            await settle();
            if (fails) throw new Error(`failure ${i}`);
            log.push(`end ${i}`);
            return i;
          })
        );
        const settled = await Promise.allSettled(tasks);
        const statuses = settled.map((s) => s.status);
        const expected = failures.map((fails) => (fails ? 'rejected' : 'fulfilled'));
        const errors = settled
          .filter((s): s is PromiseRejectedResult => s.status === 'rejected')
          .map((s) => (s.reason as Error).message)
          .join(',');
        const expectedErrors = failures
          .map((fails, i) => (fails ? `failure ${i}` : null))
          .filter((message): message is string => message !== null)
          .join(',');
        return statuses.join(',') === expected.join(',') && errors === expectedErrors && log.length === failures.length * 2 - failures.filter(Boolean).length;
      }),
      { numRuns: 20 }
    );
  });

  it('let tasks under different keys run at the same time', async () => {
    const left = deferred();
    const right = deferred();
    const started: string[] = [];
    const a = serial(`a-${++key}`, async () => {
      started.push('a');
      await right.promise;
    });
    const b = serial(`b-${++key}`, async () => {
      started.push('b');
      await left.promise;
    });
    await settle();
    expect(started.sort()).toEqual(['a', 'b']);
    left.resolve();
    right.resolve();
    await Promise.all([a, b]);
  });
});

describe('chapter writes that start from the same text', () => {
  let ws: TestWorkspace;

  beforeAll(() => {
    ws = makeWorkspace();
  });

  afterAll(() => ws.cleanup());

  it('never let two different changes from the same text both be written, and tell a refused writer what won', async () => {
    const path = '01-intro.md';
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.string(), async (first, second) => {
        if (first === second) return true;
        const baseContent = ws.read(`spec/${path}`);
        const base = hashText(baseContent);
        const results = await Promise.allSettled([
          specChange(ws.ctx, () => writeSpecFile(ws.ctx, path, first, base)),
          specChange(ws.ctx, () => writeSpecFile(ws.ctx, path, second, base)),
        ]);
        const written = results.filter((r): r is PromiseFulfilledResult<SpecFileData> => r.status === 'fulfilled');
        const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        const file = ws.read(`spec/${path}`);
        const changes = written.map((w) => w.value.content).filter((content) => content !== baseContent);
        if (new Set(changes).size > 1) return false;
        if (changes.length === 1 && file !== changes[0]) return false;
        if (changes.length === 0 && file !== baseContent) return false;
        for (const rejection of refused) {
          const conflict = rejection.reason;
          if (!(conflict instanceof HttpError) || conflict.status !== 409) return false;
          const current = (conflict.body as { file?: { content?: string } } | null)?.file?.content;
          if (current !== file) return false;
        }
        return true;
      }),
      { numRuns: 15 }
    );
  });
});

describe('the workspace watcher', () => {
  let ws: TestWorkspace;
  let ctx: ServerContext;
  let watcher: SpecWatcher;
  let events: ServerEvent[];

  beforeAll(async () => {
    ws = makeWorkspace();
    ctx = ws.ctx;
    watcher = await watchSpec(ctx);
    events = [];
    ctx.bus.subscribe((event) => events.push(event));
  });

  afterAll(() => {
    watcher.close();
    ws.cleanup();
  });

  it('announces every chapter it finds exactly once, with the file as it now is', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.string(), { minLength: 1, maxLength: 3 }), async (contents) => {
        const seen = new Map<string, string>();
        const paths: string[] = [];
        for (const [i, content] of contents.entries()) {
          const path = `watched-${i}-${Math.random().toString(36).slice(2)}.md`;
          paths.push(path);
          await specChange(ctx, async () => {
            await writeSpecFile(ctx, path, content, null);
            await watcher.flush();
          });
        }
        const announced = events.filter((event): event is Extract<ServerEvent, { type: 'files' }> => event.type === 'files');
        for (const event of announced) {
          for (const file of event.changed) {
            if (seen.has(file.path)) return false;
            seen.set(file.path, file.content);
            if (hashText(file.content) !== file.hash) return false;
          }
          if (event.removed.length > 0) return false;
        }
        return paths.every((path) => seen.get(path) === contents[paths.indexOf(path)]);
      }),
      { numRuns: 8 }
    );
  });

  it('answers a request with a scan made after it, so a file written outside Sakuban is in the next answer', async () => {
    const path = join(ws.root, 'spec', 'outside.md');
    writeFileSync(path, '# Outside\n\nWritten by another program.\n');
    const opened = await watcher.open();
    const file = opened.files.find((f) => f.path === 'outside.md');
    expect(file?.content).toBe(readFileSync(path, 'utf8'));

    writeFileSync(path, '# Outside, again\n');
    await watcher.flush();
    const announced = events.filter((event): event is Extract<ServerEvent, { type: 'files' }> => event.type === 'files');
    expect(announced.at(-1)?.changed.map((f) => f.path)).toContain('outside.md');
  });
});
