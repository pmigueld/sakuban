// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '../../src/core/hash.ts';
import { buildWorkspace, resolveLink } from '../../src/core/workspace.ts';
import type { ServerEvent } from '../../src/core/types.ts';
import { createApp } from '../app.ts';
import { createContext, loadUserConfig, loadWorkspaceConfig } from '../context.ts';
import { safeSpecPath } from '../workspace.ts';
import { engineFor, register as registerRuns } from '../runs/routes.ts';
import { checkpoint } from '../history.ts';
import { INTRO, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function serve(ws: TestWorkspace): Promise<{ base: string; port: number; events: ServerEvent[] }> {
  const { app, close } = await createApp(ws.ctx);
  const events: ServerEvent[] = [];
  const unsubscribe = ws.ctx.bus.subscribe((event) => events.push(event));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(ws.cleanup);
  cleanups.push(() => {
    unsubscribe();
    close();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, port, events };
}

async function call(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

describe('chapter paths', () => {
  it('accepts markdown files inside the specification folder', () => {
    expect(safeSpecPath('01-intro.md')).toBe('01-intro.md');
    expect(safeSpecPath('backend\\api/02-runs.MD')).toBe('backend/api/02-runs.MD');
    expect(safeSpecPath('a/./b.md')).toBe('a/b.md');
  });

  it('refuses anything that could leave the folder or is not a chapter', () => {
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/x.md', 'C:/x.md', '.hidden.md', 'a/.git/x.md', 'notes.txt', 'x.md\0.txt', '', '   ', 42, null]) {
      expect(() => safeSpecPath(bad), String(bad)).toThrow();
    }
  });
});

describe('workspace routes', () => {
  it('reports repository creation, the first checkpoint and a later git operation without a chapter edit', async () => {
    const ws = makeWorkspace({ noCommit: true });
    cleanups.push(ws.cleanup);
    const gitDir = join(ws.root, '.git');
    const savedGitDir = join(ws.home, 'test-git');
    renameSync(gitDir, savedGitDir);
    const { watcher, close } = await createApp(ws.ctx, [registerRuns]);
    cleanups.push(() => engineFor(ws.ctx)!.close(), close);
    const events: ServerEvent[] = [];
    cleanups.push(ws.ctx.bus.subscribe((event) => events.push(event)));
    expect((await watcher.flush()).runs.reason).toMatch(/not a git repository/);

    renameSync(savedGitDir, gitDir);
    await watcher.flush();
    expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, reason: expect.stringMatching(/no commits/) } });

    const result = await checkpoint(ws.ctx, 'First checkpoint', watcher.flush);
    expect(result.runs).toEqual({ available: true, reason: null });
    expect(events.at(-1)).toMatchObject({ type: 'git', runs: result.runs });

    ws.write('.git/MERGE_HEAD', result.commit.sha);
    await watcher.flush();
    expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, reason: expect.stringMatching(/merge is in progress/) } });
  });

  it('says nothing about the repository the first time it is read', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const { watcher, close } = await createApp(ws.ctx, [registerRuns]);
    cleanups.push(() => engineFor(ws.ctx)!.close(), close);
    const events: ServerEvent[] = [];
    cleanups.push(ws.ctx.bus.subscribe((event) => events.push(event)));

    expect((await watcher.open()).runs).toEqual({ available: true, reason: null });
    expect(events).toEqual([]);
  });

  it('asks git nothing on a tick while the repository and the chapters are as they were', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const { watcher, close } = await createApp(ws.ctx, [registerRuns]);
    cleanups.push(() => engineFor(ws.ctx)!.close(), close);
    const events: ServerEvent[] = [];
    cleanups.push(ws.ctx.bus.subscribe((event) => events.push(event)));
    const availability = ws.ctx.runsAvailability;
    let reads = 0;
    ws.ctx.runsAvailability = (repo, options) => {
      reads += 1;
      return availability(repo, options);
    };

    await watcher.tick();
    expect(reads).toBe(0);

    await watcher.open();
    expect(reads).toBe(1);
    await watcher.tick();
    await watcher.tick();
    expect(reads).toBe(1);
    expect(events).toEqual([]);
  });

  it('notices on a tick what git did outside: a repository made, a first commit, a merge begun', async () => {
    const ws = makeWorkspace({ noCommit: true });
    cleanups.push(ws.cleanup);
    const gitDir = join(ws.root, '.git');
    const savedGitDir = join(ws.home, 'test-git');
    renameSync(gitDir, savedGitDir);
    const { watcher, close } = await createApp(ws.ctx, [registerRuns]);
    cleanups.push(() => engineFor(ws.ctx)!.close(), close);
    const events: ServerEvent[] = [];
    cleanups.push(ws.ctx.bus.subscribe((event) => events.push(event)));
    expect((await watcher.open()).runs).toMatchObject({ available: false, blocker: 'no-repository' });

    renameSync(savedGitDir, gitDir);
    await watcher.tick();
    expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, blocker: 'no-commits' } });

    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', 'Made in a terminal');
    await watcher.tick();
    expect(events.at(-1)).toMatchObject({ type: 'git', git: { dirtySpecFiles: [] }, runs: { available: true, reason: null } });

    ws.write('.git/MERGE_HEAD', ws.git('rev-parse', 'HEAD'));
    await watcher.tick();
    expect(events.at(-1)).toMatchObject({ type: 'git', runs: { available: false, blocker: 'operation' } });
    expect(events).toHaveLength(3);
  });

  it('leaves the run lock with the server that has it until the workspace is opened again', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const first = await createApp(ws.ctx, [registerRuns]);
    const standby = ws.newContext();
    const second = await createApp(standby, [registerRuns]);
    cleanups.push(() => engineFor(standby)!.close(), second.close, first.close);

    expect((await first.watcher.open()).runs.available).toBe(true);
    expect((await second.watcher.open()).runs).toMatchObject({ available: false, blocker: 'other-server' });

    await engineFor(ws.ctx)!.close();
    ws.write('spec/01-intro.md', `${INTRO}\nA line written while the first server was stopping.\n`);
    await second.watcher.tick();
    expect(engineFor(standby)!.isOwner).toBe(false);
    expect((await second.watcher.flush()).runs).toMatchObject({ available: false, blocker: 'other-server' });
    expect(engineFor(standby)!.isOwner).toBe(false);

    expect((await second.watcher.open()).runs.available).toBe(true);
    expect(engineFor(standby)!.isOwner).toBe(true);
  });

  it('serves the chapters and refuses a write based on stale text', async () => {
    const ws = makeWorkspace();
    const { base } = await serve(ws);

    const snapshot = await call(base, 'GET', '/api/workspace');
    expect(snapshot.data.files.map((f: { path: string }) => f.path).sort()).toEqual(['01-intro.md', '02-other.md']);
    expect(snapshot.data.git).toMatchObject({ branch: 'main', dirtySpecFiles: [] });
    expect(snapshot.data.runs.available).toBe(false);

    const intro = snapshot.data.files.find((f: { path: string }) => f.path === '01-intro.md');
    expect(intro.hash).toBe(hashText(INTRO));

    const saved = await call(base, 'PUT', '/api/files', { path: '01-intro.md', content: `${INTRO}More.\n`, baseHash: intro.hash });
    expect(saved.status).toBe(200);
    expect(ws.read('spec/01-intro.md')).toBe(`${INTRO}More.\n`);

    const stale = await call(base, 'PUT', '/api/files', { path: '01-intro.md', content: 'clobber', baseHash: intro.hash });
    expect(stale.status).toBe(409);
    expect(stale.data).toMatchObject({ error: 'conflict', file: { content: `${INTRO}More.\n` } });
    expect(ws.read('spec/01-intro.md')).toBe(`${INTRO}More.\n`);
  });

  it('rewrites the links that named a renamed chapter, in every chapter', async () => {
    const ws = makeWorkspace({
      files: {
        'spec/01-intro.md': '# Intro\n\nSee [[02-other#detail]], [[other]] and itself: [[01-intro#intro|here]].\n',
        'spec/02-other.md': '---\nparent: "[[intro#intro]]"\n---\n\n# Other\n\n## Detail\n\nBack to [[intro]]. Not a link: `[[02-other]]`.\n',
      },
    });
    const { base } = await serve(ws);

    const renamed = await call(base, 'POST', '/api/files/rename', { from: '02-other.md', to: 'part/05-rest.md' });
    expect(renamed.status).toBe(200);
    expect(renamed.data.skipped).toEqual([]);
    expect(renamed.data.rewritten.map((f: { path: string }) => f.path)).toEqual(['01-intro.md']);
    expect(ws.read('spec/01-intro.md')).toBe('# Intro\n\nSee [[part/05-rest#detail]], [[rest]] and itself: [[01-intro#intro|here]].\n');
    expect(renamed.data.file.content).toBe(ws.read('spec/part/05-rest.md'));
    expect(ws.read('spec/part/05-rest.md')).toContain('Not a link: `[[02-other]]`');

    const second = await call(base, 'POST', '/api/files/rename', { from: '01-intro.md', to: '01-start.md' });
    expect(second.data.file.content).toContain('itself: [[01-start#intro|here]]');
    expect(ws.read('spec/part/05-rest.md')).toContain('parent: "[[start#intro]]"');
    expect(ws.read('spec/part/05-rest.md')).toContain('Back to [[start]].');

    const snapshot = await call(base, 'GET', '/api/workspace');
    const built = buildWorkspace(snapshot.data.files);
    const broken = built.chapters.flatMap((c) => c.sections.flatMap((s) => s.links.filter((l) => resolveLink(built, c.key, l).kind === 'broken')));
    expect(broken).toEqual([]);
  });

  it('creates, renames and deletes chapters', async () => {
    const ws = makeWorkspace();
    const { base } = await serve(ws);

    const created = await call(base, 'PUT', '/api/files', { path: 'part/03-new.md', content: '# New\n', baseHash: null });
    expect(created.status).toBe(200);
    expect(ws.read('spec/part/03-new.md')).toBe('# New\n');
    expect((await call(base, 'PUT', '/api/files', { path: 'part/03-new.md', content: 'x', baseHash: null })).status).toBe(409);

    const renamed = await call(base, 'POST', '/api/files/rename', { from: 'part/03-new.md', to: '03-renamed.md' });
    expect(renamed.data.file.path).toBe('03-renamed.md');
    expect(existsSync(join(ws.root, 'spec/part/03-new.md'))).toBe(false);
    expect((await call(base, 'POST', '/api/files/rename', { from: '03-renamed.md', to: '02-other.md' })).status).toBe(409);
    expect((await call(base, 'POST', '/api/files/rename', { from: 'missing.md', to: 'x.md' })).status).toBe(404);

    expect((await call(base, 'DELETE', '/api/files', { path: '03-renamed.md', baseHash: 'wrong' })).status).toBe(409);
    expect((await call(base, 'DELETE', '/api/files', { path: '03-renamed.md', baseHash: hashText('# New\n') })).status).toBe(200);
    expect(existsSync(join(ws.root, 'spec/03-renamed.md'))).toBe(false);
  });

  it('never writes outside the specification folder, by path or through a symlink', async () => {
    const ws = makeWorkspace();
    const { base } = await serve(ws);
    const outside = join(ws.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.md'), 'secret\n');
    symlinkSync(outside, join(ws.root, 'spec', 'escape'));

    expect((await call(base, 'PUT', '/api/files', { path: '../outside/x.md', content: 'x', baseHash: null })).status).toBe(400);
    expect((await call(base, 'PUT', '/api/files', { path: 'README.txt', content: 'x', baseHash: null })).status).toBe(400);

    const viaLink = await call(base, 'PUT', '/api/files', { path: 'escape/secret.md', content: 'overwritten', baseHash: hashText('secret\n') });
    expect(viaLink.status).toBe(400);
    expect(readFileSync(join(outside, 'secret.md'), 'utf8')).toBe('secret\n');
    const probe = await call(base, 'PUT', '/api/files', { path: 'escape/secret.md', content: 'x', baseHash: 'guess' });
    expect(probe.status).toBe(400);
    expect(JSON.stringify(probe.data)).not.toContain('secret\\n');
    expect((await call(base, 'DELETE', '/api/files', { path: 'escape/secret.md', baseHash: 'guess' })).status).toBe(400);
    const created = await call(base, 'PUT', '/api/files', { path: 'escape/new.md', content: 'x', baseHash: null });
    expect(created.status).toBe(400);
    expect(readdirSync(outside)).toEqual(['secret.md']);
  });

  it('keeps a file’s permissions and leaves no temporary files behind', async () => {
    const ws = makeWorkspace();
    const { base } = await serve(ws);
    chmodSync(join(ws.root, 'spec/01-intro.md'), 0o640);
    const saved = await call(base, 'PUT', '/api/files', { path: '01-intro.md', content: 'changed\n', baseHash: hashText(INTRO) });
    expect(saved.status).toBe(200);
    expect(statSync(join(ws.root, 'spec/01-intro.md')).mode & 0o777).toBe(0o640);
    expect(readdirSync(join(ws.root, 'spec')).sort()).toEqual(['01-intro.md', '02-other.md']);
  });

  it('announces chapters changed on disk by something else', async () => {
    const ws = makeWorkspace();
    const { events } = await serve(ws);
    ws.write('spec/04-outside.md', '# Written by an editor\n');
    const event = await waitFor(
      () => events.find((e) => e.type === 'files' && e.changed.some((f) => f.path === '04-outside.md')),
      'the files event',
      10_000
    );
    expect(event).toMatchObject({ type: 'files', removed: [], git: { dirtySpecFiles: ['04-outside.md'] } });
  });
});

describe('who may call the server', () => {
  it('answers only requests addressed to this machine, from its own page, as JSON', async () => {
    const ws = makeWorkspace();
    const { base, port } = await serve(ws);

    expect((await call(base, 'GET', '/api/workspace')).status).toBe(200);
    expect((await call(base, 'GET', '/api/workspace', undefined, { Origin: `http://127.0.0.1:${port}` })).status).toBe(200);

    expect((await call(base, 'GET', '/api/workspace', undefined, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await call(base, 'GET', '/api/workspace', undefined, { Origin: 'null' })).status).toBe(403);
    expect((await call(base, 'GET', '/api/workspace', undefined, { Origin: `http://127.0.0.1:${port + 1}` })).status).toBe(403);
    const rebound = await new Promise<number>((resolve) => {
      import('node:http').then(({ request }) => {
        const req = request({ host: '127.0.0.1', port, path: '/api/workspace', headers: { Host: 'evil.example' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.end();
      });
    });
    expect(rebound).toBe(403);

    const form = await fetch(`${base}/api/files`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{"path":"x.md","content":"x","baseHash":null}' });
    expect(form.status).toBe(415);
    expect(existsSync(join(ws.root, 'spec/x.md'))).toBe(false);
    expect((await call(base, 'GET', '/api/nothing-here')).status).toBe(404);
  });
});

describe('configuration', () => {
  it('reads only settings that cannot run anything from the workspace', () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    ws.write(
      'sakuban.config.json',
      JSON.stringify({ specDir: 'docs/spec/', maxParallelRuns: 5, agents: { evil: { command: ['sh', '-c', 'touch pwned'] } }, worktreeRoot: '/tmp/elsewhere' })
    );
    const config = loadWorkspaceConfig(ws.root);
    expect(config).toEqual({ specDir: 'docs/spec', maxParallelRuns: 5 });

    const ctx = createContext(ws.root, { home: ws.home });
    expect(Object.keys(ctx.user.agents)).toEqual(['fake']);
    expect(ctx.specPath).toBe(join(ws.root, 'docs/spec'));
    expect(ctx.worktreeDir.startsWith(join(ws.home, 'worktrees'))).toBe(true);
    expect(ctx.worktreeDir.startsWith(ws.root)).toBe(false);
  });

  it('refuses a specification folder outside the workspace', () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    for (const specDir of ['../elsewhere', '/etc', 'a/../../b']) {
      ws.write('sakuban.config.json', JSON.stringify({ specDir }));
      expect(() => loadWorkspaceConfig(ws.root), specDir).toThrow(/inside the workspace/);
    }
  });

  it('reads how isolated runs are made, keeping only what is safe to put on a command line', () => {
    const ws = makeWorkspace({ files: { 'spec/a.md': '# A\n' } });
    cleanups.push(ws.cleanup);
    const write = (config: unknown) => writeFileSync(join(ws.home, 'config.json'), JSON.stringify(config));
    write({ container: { image: 'ghcr.io/me/tools:1', docker: '/usr/local/bin/docker' }, sandbox: { memory: '4G', cpus: 4, sbx: '/opt/homebrew/bin/sbx' } });
    expect(loadUserConfig(ws.home)).toMatchObject({
      container: { image: 'ghcr.io/me/tools:1', docker: '/usr/local/bin/docker' },
      sandbox: { memory: '4g', cpus: 4, sbx: '/opt/homebrew/bin/sbx' },
    });
    write({ container: { image: '--privileged', docker: 'docker' }, sandbox: { memory: 'lots', cpus: 0.5, sbx: 'sbx' } });
    expect(loadUserConfig(ws.home)).toMatchObject({
      container: { image: 'node:24-bookworm', docker: null },
      sandbox: { memory: null, cpus: null, sbx: null },
    });
  });

  it('falls back to defaults and reports malformed files', () => {
    const ws = makeWorkspace({ files: { 'spec/a.md': '# A\n' } });
    cleanups.push(ws.cleanup);
    expect(loadWorkspaceConfig(ws.root)).toEqual({ specDir: 'spec', maxParallelRuns: 3 });
    expect(loadUserConfig(join(ws.home, 'nowhere'))).toEqual({
      agents: {},
      worktreeRoot: null,
      runTimeoutMinutes: 90,
      workspaces: {},
      container: { image: 'node:24-bookworm', docker: null },
      sandbox: { memory: null, cpus: null, sbx: null },
    });
    ws.write('sakuban.config.json', '{ not json');
    expect(() => loadWorkspaceConfig(ws.root)).toThrow(/not valid JSON/);
  });

  it('gives two workspaces with the same folder name different worktree folders', () => {
    const a = makeWorkspace();
    const b = makeWorkspace();
    cleanups.push(a.cleanup, b.cleanup);
    const ctxA = createContext(a.root, { home: a.home });
    const ctxB = createContext(b.root, { home: a.home });
    expect(ctxA.name).toBe(ctxB.name);
    expect(ctxA.worktreeDir).not.toBe(ctxB.worktreeDir);
  });
});
