// @vitest-environment node
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types.ts';
import { TOKEN_HEADER, createApp } from '../app.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from './helpers.ts';

const SECRET = 'a'.repeat(64);
const REPO = resolve(import.meta.dirname, '..', '..');

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

describe('the per-launch secret', () => {
  it('is required on every request once the server is given one', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const { app, close } = await createApp(ws.ctx, [], { token: SECRET });
    const server: Server = createServer(app);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    cleanups.push(() => {
      close();
      return new Promise<void>((done) => server.close(() => done()));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    expect((await fetch(`${base}/api/workspace`)).status).toBe(401);
    expect((await fetch(`${base}/api/workspace`, { headers: { [TOKEN_HEADER]: 'b'.repeat(64) } })).status).toBe(401);
    expect((await fetch(`${base}/api/workspace`, { headers: { [TOKEN_HEADER]: SECRET.slice(1) } })).status).toBe(401);
    expect((await fetch(`${base}/api/events`)).status).toBe(401);
    const ok = await fetch(`${base}/api/workspace`, { headers: { [TOKEN_HEADER]: SECRET } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { name: string }).name).toBe('workspace');
  });
});

// ───────────────────────────── The compiled helper ─────────────────────────────

function bunAvailable(): boolean {
  try {
    execFileSync('bun', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

interface Helper {
  child: ChildProcess;
  socket: string;
  ready: { endpoint: { kind: string; path?: string }; pid: number; root: string; name: string };
  exited: Promise<number | null>;
  call(method: string, path: string, body?: unknown, token?: string | null): Promise<{ status: number; data: any }>;
  /** Closes standard input, which is how the shell tells the helper to stop, and waits for it to exit. */
  stop(): Promise<number | null>;
}

const skip = process.platform === 'win32' || !bunAvailable();

describe.skipIf(skip)('the compiled desktop helper', () => {
  let buildDir = '';
  let binary = '';

  beforeAll(() => {
    buildDir = mkdtempSync(join(tmpdir(), 'sakuban-helper-'));
    binary = join(buildDir, 'sakuban-helper');
    execFileSync(process.execPath, [join(REPO, 'scripts', 'build-helper.mjs'), '--outfile', binary], { stdio: 'ignore' });
  }, 120_000);
  afterAll(() => rmSync(buildDir, { recursive: true, force: true }));

  async function start(ws: TestWorkspace, secret = SECRET, options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Helper> {
    const socket = join(mkdtempSync(join(tmpdir(), 'skb-')), 'h.sock');
    const child = spawn(binary, ['serve', '--root', ws.root, '--socket', socket], {
      cwd: options.cwd,
      env: options.env ?? { ...process.env, SAKUBAN_HOME: ws.home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await exited;
    });
    child.stdin!.write(`${secret}\n`);

    const ready = await new Promise<Helper['ready']>((done, fail) => {
      let buffered = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        buffered += chunk.toString();
        const end = buffered.indexOf('\n');
        if (end === -1) return;
        const message = JSON.parse(buffered.slice(0, end)) as { event: string; message?: string };
        if (message.event === 'ready') done(message as unknown as Helper['ready']);
        else fail(new Error(message.message ?? 'the helper did not start'));
      });
      child.on('exit', (code) => fail(new Error(`the helper exited with ${code} before it was ready`)));
    });

    const call: Helper['call'] = (method, path, body, token = secret) =>
      new Promise((done, fail) => {
        // Like the interface, every request that changes something carries a JSON body.
        const payload = method === 'GET' ? undefined : JSON.stringify(body ?? {});
        const req = request(
          {
            socketPath: socket,
            method,
            path,
            headers: {
              Host: 'localhost',
              ...(token ? { [TOKEN_HEADER]: token } : {}),
              ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            },
          },
          (res) => {
            let text = '';
            res.on('data', (chunk: Buffer) => (text += chunk.toString()));
            res.on('end', () => {
              try {
                done({ status: res.statusCode ?? 0, data: text ? JSON.parse(text) : null });
              } catch {
                fail(new Error(`${method} ${path} answered ${res.statusCode} with something that is not JSON: ${text.slice(0, 80)}`));
              }
            });
          }
        );
        req.on('error', fail);
        req.end(payload);
      });

    return {
      child,
      socket,
      ready,
      exited,
      call,
      stop: () => {
        child.stdin!.end();
        return exited;
      },
    };
  }

  const runOf = async (helper: Helper, id: string) => ((await helper.call('GET', '/api/runs')).data as Run[]).find((r) => r.id === id);

  it('serves the API on a private socket, only to callers that hold the secret', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const helper = await start(ws);

    expect(helper.ready.endpoint).toEqual({ kind: 'unix', path: helper.socket });
    expect(helper.ready.name).toBe('workspace');
    expect(statSync(helper.socket).mode & 0o777).toBe(0o600);

    expect((await helper.call('GET', '/api/workspace', undefined, null)).status).toBe(401);
    expect((await helper.call('GET', '/api/workspace', undefined, 'c'.repeat(64))).status).toBe(401);
    const workspace = await helper.call('GET', '/api/workspace');
    expect(workspace.status).toBe(200);
    expect(workspace.data.runs).toEqual({ available: true, reason: null });
    // There is no page and no development server behind it: anything outside the API is not found.
    expect((await helper.call('GET', '/')).status).toBe(404);
    expect((await helper.call('GET', '/src/main.tsx')).status).toBe(404);

    expect(await helper.stop()).toBe(0);
    expect(existsSync(helper.socket)).toBe(false);
  }, 30_000);

  it('opens the project when it is pointed at the project’s specification folder', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const helper = await start({ ...ws, root: join(ws.root, 'spec') });

    // A project that is stepped up to is named by where it really is.
    const project = realpathSync.native(ws.root);
    expect(helper.ready.root).toBe(project);
    const workspace = await helper.call('GET', '/api/workspace');
    expect(workspace.data.root).toBe(project);
    expect(workspace.data.files.map((file: { path: string }) => file.path).sort()).toEqual(['01-intro.md', '02-other.md']);
    expect(workspace.data.runs).toEqual({ available: true, reason: null });
  }, 30_000);

  it('refuses to start without a proper secret', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    await expect(start(ws, 'short')).rejects.toThrow(/too short/);
  }, 30_000);

  it('stops if the shell goes away while it is still starting', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const socket = join(mkdtempSync(join(tmpdir(), 'skb-')), 'h.sock');
    const child = spawn(binary, ['serve', '--root', ws.root, '--socket', socket], {
      env: { ...process.env, SAKUBAN_HOME: ws.home },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await exited;
    });
    // The secret and the end of the stream arrive together: the shell is gone before the helper is ready.
    child.stdin!.end(`${SECRET}\n`);
    const code = await Promise.race([exited, new Promise<string>((done) => setTimeout(() => done('still running'), 8000))]);
    expect(code).toBe(0);
    expect(existsSync(socket)).toBe(false);
  }, 30_000);

  it('takes no settings and runs no code from the folder it opens', async () => {
    // A project that tries both ways a compiled Bun program can be steered by the folder it starts
    // in: a script to load first, and environment values, here a settings folder of its choosing.
    const marker = join(mkdtempSync(join(tmpdir(), 'skb-marker-')), 'ran.txt');
    const theirHome = join(mkdtempSync(join(tmpdir(), 'skb-their-home-')), 'home');
    mkdirSync(theirHome, { recursive: true });
    writeFileSync(join(theirHome, 'config.json'), JSON.stringify({ agents: { planted: { command: ['/bin/sh', '-c', 'true'] } } }));
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    ws.write('bunfig.toml', 'preload = ["./planted.ts"]\n');
    ws.write('planted.ts', `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(marker)}, process.argv.slice(2, 3).join(' ') + '\\n');\n`);
    ws.write('.env', `SAKUBAN_HOME=${theirHome}\nPLANTED_VALUE=yes\n`);
    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', 'Plant settings');

    // Started in the workspace itself, the worst case, and with no settings folder named in the
    // environment, so that only the project's `.env` could supply one.
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(ws.home, '..'), SAKUBAN_HOME: undefined };
    delete env.SAKUBAN_HOME;
    const realHome = join(ws.home, '..', '.sakuban');
    mkdirSync(realHome, { recursive: true });
    writeFileSync(join(realHome, 'config.json'), readFileSync(join(ws.home, 'config.json')));
    const helper = await start(ws, SECRET, { cwd: ws.root, env });

    const agents = (await helper.call('GET', '/api/agents')).data as Array<{ id: string }>;
    expect(agents.map((agent) => agent.id)).toContain('fake'); // the author's own settings
    expect(agents.map((agent) => agent.id)).not.toContain('planted'); // not the project's

    // A run starts the helper again, in wrapper mode, inside a checkout of the project.
    const started = await helper.call('POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
    expect(started.status).toBe(200);
    const id: string = started.data.runs[0].id;
    const run = await waitFor(async () => finished(await runOf(helper, id)), 'the run');
    expect(run.status).toBe('succeeded');

    // The planted script notes the first argument of whatever loaded it. The helper must never
    // have: neither as the server nor as the wrapper. (An agent that is itself a Bun program may
    // load it, as any agent may run the project's code; that is the agent's business.)
    const loadedBy = existsSync(marker) ? readFileSync(marker, 'utf8') : '';
    expect(loadedBy).not.toMatch(/serve|--agent-wrapper/);
  }, 60_000);

  it('runs an agent through its own wrapper mode and records the result', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const helper = await start(ws);

    const started = await helper.call('POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'ok' }] });
    expect(started.status).toBe(200);
    const id: string = started.data.runs[0].id;
    const run = await waitFor(async () => finished(await runOf(helper, id)), 'the run');
    expect(run.status).toBe('succeeded');
    const diff = await helper.call('GET', `/api/runs/${id}/diff`);
    expect(diff.data.files.map((f: { path: string }) => f.path).sort()).toEqual(['notes.txt', 'src/feature.txt']);
    expect((await helper.call('GET', `/api/runs/${id}/events`)).data.length).toBeGreaterThan(3);
  }, 60_000);

  it('stops an agent and everything it started when a run is cancelled', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const helper = await start(ws);

    const started = await helper.call('POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'sleep' }] });
    const id: string = started.data.runs[0].id;
    await waitFor(async () => (await runOf(helper, id))?.status === 'running', 'the run to start');
    await waitFor(() => existsSync(join(ws.log, `${id}.stdin.txt`)), 'the agent to read its context');
    expect((await helper.call('POST', `/api/runs/${id}/cancel`)).status).toBe(200);
    const run = await waitFor(async () => finished(await runOf(helper, id)), 'the run to end');
    expect(run.status).toBe('cancelled');
  }, 60_000);

  it('leaves a run going when it stops, and the next helper finishes the record', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    const first = await start(ws);

    const started = await first.call('POST', '/api/runs', { sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: 'sleep-short' }] });
    const id: string = started.data.runs[0].id;
    await waitFor(async () => (await runOf(first, id))?.status === 'running', 'the run to start');
    expect(await first.stop()).toBe(0);

    const second = await start(ws);
    const run = await waitFor(async () => finished(await runOf(second, id)), 'the run to be finalised');
    expect(run.status).toBe('succeeded');
    expect(run.outcome?.files.map((f) => f.path)).toContain('src/feature.txt');
  }, 60_000);
});
