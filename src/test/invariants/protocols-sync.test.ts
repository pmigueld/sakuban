import fc from 'fast-check';
import { createActor, fromCallback, fromPromise } from 'xstate';
import { describe, expect, it } from 'bun:test';
import type { AgentInfo, Run, ServerEvent, SpecFileData, WorkspaceSnapshot } from '../../core';
import { hashText } from '../../core';
import { resourceMachine } from '../../lib/resourceMachine';
import { sessionMachine } from '../../store/sessionMachine';
import type { SessionEvent } from '../../store/sessionMachine';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const file = (value: number): SpecFileData => ({ path: 'x.md', content: String(value), hash: hashText(String(value)), mtimeMs: 0 });

const snapshotOf = (value: number): WorkspaceSnapshot => ({
  name: 'ws',
  root: '/ws',
  specDir: 'spec',
  git: null,
  files: [file(value)],
  runs: { available: false, reason: null },
  runMode: 'execute',
});

const eventOf = (value: number): ServerEvent => ({ type: 'files', changed: [file(value)], removed: [], git: null });

function valueOf(event: ServerEvent): number {
  if (event.type !== 'files') throw new Error(`Expected a files event, not ${event.type}`);
  return Number(event.changed[0].content);
}

interface Fetch {
  at: number;
  resolve(): void;
}

function makeLab() {
  let push: ((event: SessionEvent) => void) | null = null;
  let server = 0;
  let page = 0;
  let fetches: Fetch[] = [];
  let undelivered: number[] = [];

  const provided = sessionMachine.provide({
    actors: {
      stream: fromCallback<SessionEvent>(({ sendBack }) => {
        push = sendBack;
        return () => {
          push = null;
        };
      }),
      fetchSnapshot: fromPromise<WorkspaceSnapshot>(() => {
        const at = server;
        return new Promise((resolve) => fetches.push({ at, resolve: () => resolve(snapshotOf(at)) }));
      }),
      fetchRuns: fromPromise<Run[]>(async () => []),
      fetchAgents: fromPromise<AgentInfo[]>(async () => []),
    },
    actions: {
      applyEvent: (_args, { event }) => {
        page = valueOf(event);
      },
      applySnapshot: (_args, { snapshot, replay }) => {
        let value = Number(snapshot.files[0].content);
        for (const event of replay) value = valueOf(event);
        page = value;
      },
    },
  });

  const actor = createActor(provided).start();
  const send = (event: SessionEvent) => {
    if (!push) throw new Error('The stream is not connected');
    push(event);
  };
  return {
    actor,
    page: () => page,
    server: () => server,
    emit: () => {
      server += 1;
      undelivered.push(server);
    },
    deliver: () => {
      if (undelivered.length === 0) return false;
      send({ type: 'SERVER_EVENT', event: eventOf(undelivered.shift()!) });
      return true;
    },
    deliverAt: (index: number) => {
      if (index < 0 || index >= undelivered.length) return false;
      send({ type: 'SERVER_EVENT', event: eventOf(undelivered.splice(index, 1)[0]) });
      return true;
    },
    answer: () => {
      const next = fetches.shift();
      if (!next) return false;
      next.resolve();
      return true;
    },
    down: () => {
      send({ type: 'STREAM_DOWN' });
      undelivered = [];
    },
    up: () => send({ type: 'STREAM_UP' }),
    load: () => actor.send({ type: 'LOAD' }),
    pending: () => fetches.length,
    settle: async () => {
      for (let step = 0; step < 80; step++) {
        await tick();
        if (fetches.length > 0) {
          fetches.shift()!.resolve();
          continue;
        }
        if (undelivered.length > 0) {
          send({ type: 'SERVER_EVENT', event: eventOf(undelivered.shift()!) });
          continue;
        }
        const workspace = actor.getSnapshot().value.workspace;
        if (workspace === 'failed' || (typeof workspace === 'object' && workspace.ready === 'settled')) return;
      }
    },
  };
}

type Step = 'emit' | 'deliver' | 'load' | 'down' | 'up' | 'answer';

const steps = fc.array(fc.constantFrom<Step>('emit', 'deliver', 'load', 'down', 'up', 'answer'), { minLength: 1, maxLength: 12 });

describe('the page and the server connection', () => {
  it('show the server’s newest value once every event has been delivered and the machine has settled', async () => {
    await fc.assert(
      fc.asyncProperty(steps, async (sequence) => {
        const lab = makeLab();
        lab.actor.send({ type: 'CONNECT' });
        lab.up();
        lab.load();
        await tick();
        for (const step of sequence) {
          if (step === 'emit') lab.emit();
          else if (step === 'deliver') lab.deliver();
          else if (step === 'load') {
            lab.load();
            lab.emit();
          }
          else if (step === 'down') lab.down();
          else if (step === 'up') lab.up();
          else lab.answer();
        }
        lab.up();
        await lab.settle();
        return lab.page() === lab.server();
      }),
      { numRuns: 25 }
    );
  });
});

type ReadOp = 'reset' | 'refresh' | 'resolve-oldest' | 'resolve-newest' | 'reject-oldest' | 'reject-newest';

describe('the resource machine', () => {
  it('letting only the newest read’s answer through, whatever order the replaced reads answer in', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom<ReadOp>('reset', 'refresh', 'resolve-oldest', 'resolve-newest', 'reject-oldest', 'reject-newest'), { minLength: 2, maxLength: 10 }), async (ops) => {
        interface Read {
          index: number;
          value: number;
          resolve(value: number): void;
          reject(error: Error): void;
        }
        let reads: Read[] = [];
        let count = 0;
        let current = 0;
        const load = () =>
          new Promise<number>((resolve, reject) => {
            count += 1;
            current = count;
            reads.push({ index: count, value: count, resolve, reject });
          });
        const actor = createActor(resourceMachine, { input: { key: 'k0', load } }).start();
        let good = true;
        for (const op of ops) {
          await tick();
          if (op === 'reset' || op === 'refresh') {
            const before = count;
            if (op === 'reset') actor.send({ type: 'RESET', key: `k${count}` });
            else actor.send({ type: 'REFRESH' });
            await tick();
            if (count <= before) good = false;
            continue;
          }
          if (reads.length === 0) continue;
          const index = op.endsWith('oldest') ? 0 : reads.length - 1;
          const read = reads[index];
          const newest = read.index === current;
          const before = actor.getSnapshot().context.data;
          if (op.startsWith('resolve')) read.resolve(read.value);
          else read.reject(new Error(`read ${read.value} failed`));
          await tick();
          const context = actor.getSnapshot().context;
          if (!newest && context.data !== before) good = false;
          if (newest && op.startsWith('resolve') && context.data !== read.value) good = false;
          if (newest && op.startsWith('reject') && context.error === null) good = false;
          reads = reads.filter((_, i) => i !== index);
        }
        while (reads.length > 0) {
          const read = reads.pop()!;
          read.resolve(read.value);
          await tick();
        }
        actor.stop();
        return good;
      }),
      { numRuns: 20 }
    );
  });
});
