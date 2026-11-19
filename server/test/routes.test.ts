// @vitest-environment node
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types.ts';
import { createApp } from '../app.ts';
import { register as registerHistory } from '../history.ts';
import { engineFor, register as registerRuns } from '../runs/routes.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function serve(ws: TestWorkspace): Promise<string> {
  const { app, close } = await createApp(ws.ctx, [registerRuns, registerHistory]);
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    close();
    engineFor(ws.ctx)?.close();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function call(base: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

describe('run routes', () => {
  it('serve the run lifecycle and validate ids and paths', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const base = await serve(ws);

    const workspace = await call(base, 'GET', '/api/workspace');
    expect(workspace.data.runs).toEqual({ available: true, reason: null });

    const agents = await call(base, 'GET', '/api/agents');
    expect(agents.data.find((a: { id: string }) => a.id === 'fake')).toMatchObject({ available: true, models: [{ id: 'ok', label: 'ok' }], defaultModel: 'ok' });
    expect(agents.data.map((a: { id: string }) => a.id)).toEqual(['claude', 'pi', 'opencode', 'fake']);

    const started = await call(base, 'POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'spec' }] });
    expect(started.status).toBe(200);
    const id: string = started.data.runs[0].id;
    await waitFor(async () => finished((await call(base, 'GET', '/api/runs')).data.find((r: Run) => r.id === id)), 'the run');

    expect((await call(base, 'GET', `/api/runs/${id}/context`)).data.context).toContain('<sakuban_run');
    expect((await call(base, 'GET', `/api/runs/${id}/events`)).data.length).toBeGreaterThan(3);
    const diff = await call(base, 'GET', `/api/runs/${id}/diff?scope=spec`);
    expect(diff.data.files.map((f: { path: string }) => f.path)).toEqual(['spec/01-intro.md']);

    // Validation: a path that would be a git option, ids that would be paths.
    const probe = join(ws.root, 'probe.txt');
    const injected = await call(base, 'GET', `/api/runs/${id}/diff?path=${encodeURIComponent(`--output=${probe}`)}`);
    expect(injected.status).toBe(400);
    expect(existsSync(probe)).toBe(false);
    expect((await call(base, 'GET', `/api/runs/${id}/diff?path=..%2Fx`)).status).toBe(400);
    expect((await call(base, 'GET', `/api/runs/${id}/diff?scope=everything`)).status).toBe(400);
    expect((await call(base, 'GET', '/api/runs/..%2F..%2Fetc/context')).status).toBe(400);
    expect((await call(base, 'GET', '/api/runs/not-a-run/events')).status).toBe(400);
    expect((await call(base, 'GET', '/api/runs/20200101-000000000-aaaaaa/events')).status).toBe(404);
    expect((await call(base, 'POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'all', targets: [] })).status).toBe(400);
    expect((await call(base, 'POST', '/api/runs', { sectionRef: '01-intro#nope', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] })).status).toBe(404);
    expect((await call(base, 'POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'nobody' }] })).status).toBe(400);

    const verdict = await call(base, 'POST', `/api/runs/${id}/verdict`, { verdict: 'adopted' });
    expect(verdict.data.verdict).toBe('adopted');
    expect((await call(base, 'POST', `/api/runs/${id}/verdict`, { verdict: 'maybe' })).status).toBe(400);

    const worktrees = await call(base, 'GET', '/api/git/worktrees');
    expect(worktrees.data.find((w: { runId: string | null }) => w.runId === id)).toMatchObject({ branch: started.data.runs[0].branch, isMain: false });
    expect(worktrees.data[0].isMain).toBe(true);

    const removed = await call(base, 'POST', `/api/runs/${id}/remove-worktree`, {});
    expect(removed.data.worktreeRemoved).toBe(true);
    expect(existsSync(started.data.runs[0].worktreePath)).toBe(false);
    // The branch survives a worktree removal, so the diff still answers.
    expect((await call(base, 'GET', `/api/runs/${id}/diff?scope=code`)).data.files.length).toBe(2);

    expect((await call(base, 'DELETE', `/api/runs/${id}`, {})).data).toEqual({ ok: true });
    expect(ws.git('branch', '--list', 'sakuban/*')).toBe('');
    expect((await call(base, 'GET', '/api/runs')).data).toEqual([]);
  });

  it('rename of a chapter carries stored refs along', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const base = await serve(ws);
    const started = await call(base, 'POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'chain', targets: [{ agentId: 'fake', model: 'ok' }] });
    const id: string = started.data.runs[0].id;
    await waitFor(async () => finished((await call(base, 'GET', '/api/runs')).data.find((r: Run) => r.id === id)), 'the run');
    const file = (await call(base, 'GET', '/api/workspace')).data.files.find((f: { path: string }) => f.path === '01-intro.md');
    expect(file).toBeTruthy();
    expect((await call(base, 'POST', '/api/files/rename', { from: '01-intro.md', to: 'part/01-introduction.md' })).status).toBe(200);
    const run: Run = (await call(base, 'GET', '/api/runs')).data[0];
    expect(run.sectionRef).toBe('part/01-introduction#goals');
    expect(run.coveredRefs).toEqual(['part/01-introduction#goals']);
    expect(run.contextParts.find((p) => p.role === 'lineage')!.ref).toBe('part/01-introduction#intro');
  });

  it('lets one request change a chapter at a time', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const base = await serve(ws);

    const contents = Array.from({ length: 5 }, (_, i) => `# Attempt ${i}\n`);
    const attempts = await Promise.all(
      contents.map((content) => call(base, 'PUT', '/api/files', { path: '03-new.md', content, baseHash: null }))
    );
    expect(attempts.map((a) => a.status).sort()).toEqual([200, 409, 409, 409, 409]);
    // The chapter is the text of the one request that got through, not a mixture of them.
    const winner = attempts.find((a) => a.status === 200);
    expect(contents).toContain(ws.read('spec/03-new.md'));
    expect(ws.read('spec/03-new.md')).toBe(winner?.data.file.content);
  });

  it('history routes answer', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const base = await serve(ws);
    expect((await call(base, 'GET', '/api/history')).data.map((c: { subject: string }) => c.subject)).toEqual(['Initial']);
    expect((await call(base, 'GET', '/api/history/section?ref=01-intro%23goals')).data).toHaveLength(1);
    expect((await call(base, 'POST', '/api/checkpoint', { message: 'x' })).status).toBe(409);
    expect((await call(base, 'POST', '/api/checkpoint', 'not json')).status).toBe(400);
  });
});
