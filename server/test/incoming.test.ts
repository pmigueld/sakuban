// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '../../src/core/hash.ts';
import type { ServerEvent } from '../../src/core/types.ts';
import { createApp } from '../app.ts';
import { decideIncoming, enqueueIncoming, incomingFolder, readQueue } from '../incoming/queue.ts';
import { register as registerIncoming } from '../incoming/routes.ts';
import { writeSpecFile } from '../workspace.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from './helpers.ts';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'sakuban.mjs');
const CHANGED = INTRO.replace('Build a feature.', 'Build two features.');
const BOTH = INTRO.replace('The product in one line.', 'The product in one sentence.').replace('Build a feature.', 'Build two features.');

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

function workspace(): TestWorkspace {
  const ws = makeWorkspace();
  cleanups.push(ws.cleanup);
  return ws;
}

async function serve(ws: TestWorkspace): Promise<string> {
  const { app, close } = await createApp(ws.ctx, [registerIncoming]);
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        close();
        server.close(() => resolve());
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function call(base: string, method: string, path: string, body?: unknown, contentType = 'application/json') {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

function propose(ws: TestWorkspace, args: string[], input?: string) {
  const result = spawnSync(process.execPath, [BIN, 'propose', ...args, '--root', ws.root], {
    cwd: ws.root,
    input,
    encoding: 'utf8',
    env: { ...process.env, SAKUBAN_HOME: ws.home },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('the queue of outside changes', () => {
  it('keeps one file per entry in the workspace’s Sakuban folder, never in the specification', () => {
    const ws = workspace();
    const entry = enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    expect(entry).toMatchObject({ path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    expect(Number.isNaN(Date.parse(entry.when))).toBe(false);
    const folder = incomingFolder(ws.ctx);
    expect(existsSync(join(folder, `${entry.id}.json`))).toBe(true);
    expect(folder.startsWith(join(ws.home, 'state'))).toBe(true);
    expect(folder.startsWith(ws.root)).toBe(false);
    expect(existsSync(join(ws.root, 'incoming'))).toBe(false);
    expect(readQueue(ws.ctx)).toEqual([entry]);
    expect(readFileSync(join(ws.root, 'spec', '01-intro.md'), 'utf8')).toBe(INTRO);
  });

  it('refuses a text equal to the chapter and two empty sides', () => {
    const ws = workspace();
    expect(() => enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: INTRO, who: 'agent-x' })).toThrow(/nothing to queue/);
    expect(() => enqueueIncoming(ws.ctx, { path: '03-new.md', base: null, proposed: null, who: 'agent-x' })).toThrow(/no text to add/);
    expect(readQueue(ws.ctx)).toEqual([]);
  });

  it('refuses a path that could leave the specification folder', () => {
    const ws = workspace();
    for (const path of ['../x.md', 'a/../../x.md', '/etc/x.md', '.hidden.md', 'a/.git/x.md', 'notes.txt', 'a\\b.md']) {
      expect(() => enqueueIncoming(ws.ctx, { path, base: null, proposed: '# x\n', who: 'agent-x' }), path).toThrow();
    }
    expect(readQueue(ws.ctx)).toEqual([]);
  });

  it('is bounded in count and in the size of a text, with errors that say so', () => {
    const ws = workspace();
    const folder = incomingFolder(ws.ctx);
    mkdirSync(folder, { recursive: true });
    const when = new Date().toISOString();
    for (let i = 0; i < 200; i++) {
      writeFileSync(
        join(folder, `entry${i}-abcdef123456.json`),
        JSON.stringify({ path: '01-intro.md', base: INTRO, proposed: `${INTRO}${i}\n`, who: 'agent-x', when })
      );
    }
    expect(() => enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' })).toThrow(/queue of outside changes is full/);
    const other = workspace();
    const text = 'x'.repeat(2 * 1024 * 1024 + 1);
    expect(() => enqueueIncoming(other.ctx, { path: '03-new.md', base: null, proposed: text, who: 'agent-x' })).toThrow(/larger than the 2 MiB/);
  });
});

describe('the incoming routes', () => {
  it('list changes and record one decision per proposal, dropping a change once every part is decided', async () => {
    const ws = workspace();
    const base = await serve(ws);
    expect((await call(base, 'GET', '/api/incoming')).data).toEqual({ entries: [], decisions: {} });
    const entry = enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: BOTH, who: 'agent-x' });
    const listing = await call(base, 'GET', '/api/incoming');
    expect(listing.data.entries.map((e: { id: string }) => e.id)).toEqual([entry.id]);
    expect(listing.data.decisions).toEqual({});

    const first = await call(base, 'POST', `/api/incoming/${entry.id}/proposals`, { key: '01-intro.md#intro', decision: 'declined' });
    expect(first.status).toBe(200);
    expect(first.data.decisions[entry.id]).toEqual({ '01-intro.md#intro': 'declined' });
    expect(first.data.entries.map((e: { id: string }) => e.id)).toEqual([entry.id]);

    const second = await call(base, 'POST', `/api/incoming/${entry.id}/proposals`, { key: '01-intro.md#goals', decision: 'accepted' });
    expect(second.data.entries).toEqual([]);
    expect(readQueue(ws.ctx)).toEqual([]);
  });

  it('drops a change that no longer differs from the chapter', async () => {
    const ws = workspace();
    const entry = enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    await writeSpecFile(ws.ctx, '01-intro.md', CHANGED, hashText(INTRO));
    const listing = await call(await serve(ws), 'GET', '/api/incoming');
    expect(listing.data.entries).toEqual([]);
    expect(existsSync(join(incomingFolder(ws.ctx), `${entry.id}.json`))).toBe(false);
  });

  it('refuses bad ids, keys, decisions, bodies and content types', async () => {
    const ws = workspace();
    const entry = enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    const base = await serve(ws);
    expect((await call(base, 'POST', '/api/incoming/..%2F..%2Fx/proposals', { key: 'k', decision: 'declined' })).status).toBe(400);
    expect((await call(base, 'POST', `/api/incoming/${entry.id}/proposals`, { key: '', decision: 'declined' })).status).toBe(400);
    expect((await call(base, 'POST', `/api/incoming/${entry.id}/proposals`, { key: 'k', decision: 'maybe' })).status).toBe(400);
    expect((await call(base, 'POST', '/api/incoming/missing-abcdef123456/proposals', { key: 'k', decision: 'declined' })).status).toBe(404);
    expect((await call(base, 'POST', `/api/incoming/${entry.id}/proposals`, 'key=k', 'text/plain')).status).toBe(415);
    expect((await call(base, 'GET', '/api/incoming')).status).toBe(200);
  });

  it('removes its temporary file when the decisions cannot be written', async () => {
    const ws = workspace();
    const entry = enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    mkdirSync(join(ws.ctx.stateDir, 'incoming-decisions.json'), { recursive: true });
    await expect(decideIncoming(ws.ctx, entry.id, { key: '01-intro.md#goals', decision: 'declined' }, () => INTRO)).rejects.toBeTruthy();
    expect(readdirSync(ws.ctx.stateDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('publishes an event when a program queues something', async () => {
    const ws = workspace();
    const { watcher, close } = await createApp(ws.ctx, [registerIncoming]);
    cleanups.push(() => close());
    const events: ServerEvent[] = [];
    const unsubscribe = ws.ctx.bus.subscribe((event) => events.push(event));
    cleanups.push(unsubscribe);
    enqueueIncoming(ws.ctx, { path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-x' });
    await watcher.tick();
    expect(events.filter((event) => event.type === 'incoming')).toHaveLength(1);
    await watcher.tick();
    expect(events.filter((event) => event.type === 'incoming')).toHaveLength(1);
  });
});

describe('sakuban propose', () => {
  it('queues a chapter from a file, labelled by --from', () => {
    const ws = workspace();
    const file = join(ws.root, 'proposal.md');
    writeFileSync(file, CHANGED);
    const result = propose(ws, ['01-intro.md', 'proposal.md', '--from', 'agent-z']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Queued 01-intro.md');
    const [entry] = readQueue(ws.ctx);
    expect(entry).toMatchObject({ path: '01-intro.md', base: INTRO, proposed: CHANGED, who: 'agent-z' });
  }, 20_000);

  it('reads standard input when no file is named', () => {
    const ws = workspace();
    const result = propose(ws, ['01-intro.md'], CHANGED);
    expect(result.status).toBe(0);
    const [entry] = readQueue(ws.ctx);
    expect(entry).toMatchObject({ base: INTRO, proposed: CHANGED, who: 'a program' });
  }, 20_000);

  it('queues a new chapter, and refuses a text equal to the chapter now', () => {
    const ws = workspace();
    const created = propose(ws, ['03-new.md'], '# New\n');
    expect(created.status).toBe(0);
    expect(readQueue(ws.ctx).map((entry) => entry.path)).toEqual(['03-new.md']);
    expect(readQueue(ws.ctx)[0].base).toBeNull();
    const same = propose(ws, ['01-intro.md'], INTRO);
    expect(same.status).toBe(1);
    expect(same.stderr).toContain('nothing to queue');
    expect(readQueue(ws.ctx)).toHaveLength(1);
  }, 20_000);

  it('refuses a path outside the specification folder', () => {
    const ws = workspace();
    const outside = propose(ws, ['../escape.md'], '# x\n');
    expect(outside.status).toBe(1);
    expect(outside.stderr).toMatch(/relative to the specification folder|leave the specification folder/);
    expect(readQueue(ws.ctx)).toEqual([]);
  }, 20_000);

  it('refuses a symlink that leads out of the specification folder', () => {
    const ws = workspace();
    const secret = join(ws.root, 'secret.md');
    writeFileSync(secret, '# Secret\n');
    symlinkSync(secret, join(ws.root, 'spec', 'linked.md'));
    const linked = propose(ws, ['linked.md'], '# x\n');
    expect(linked.status).toBe(1);
    expect(linked.stderr).toContain('resolves outside the specification folder');
    expect(readQueue(ws.ctx)).toEqual([]);
  }, 20_000);

  it('refuses an empty --from label', () => {
    const ws = workspace();
    const empty = propose(ws, ['01-intro.md', '--from', '  '], CHANGED);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('--from needs a label');
    expect(readQueue(ws.ctx)).toEqual([]);
  }, 20_000);
});
