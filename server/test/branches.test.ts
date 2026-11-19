// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { branchProposals, decideBranchProposal, listBranches, register } from '../branches.ts';
import { createContext } from '../context.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from './helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

function setup(options: Parameters<typeof makeWorkspace>[0] = {}): TestWorkspace {
  const ws = makeWorkspace(options);
  cleanups.push(ws.cleanup);
  return ws;
}

function commit(ws: TestWorkspace, message: string): void {
  ws.git('add', '-A');
  ws.git('commit', '-q', '-m', message);
}

/** Commits `edit` on a branch of its own, then returns to the author's branch. */
function onBranch(ws: TestWorkspace, name: string, edit: () => void, from?: string): void {
  ws.git('checkout', '-q', '-b', name, ...(from ? [from] : []));
  edit();
  commit(ws, name);
  ws.git('checkout', '-q', 'main');
}

async function serve(ws: TestWorkspace): Promise<string> {
  const { app, close } = await createApp(ws.ctx, [register]);
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    close();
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

describe('listing branches', () => {
  it('lists the branches that changed the specification, and no others', async () => {
    const ws = setup();
    const initial = ws.git('rev-parse', 'HEAD');
    onBranch(ws, 'feature', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build a feature, on the branch.')));
    onBranch(ws, 'code-only', () => ws.write('src/app.txt', 'app v2\n'));
    onBranch(ws, 'sakuban/goals-20261114-061502123-k3x9q2', () => ws.write('spec/02-other.md', '# Other\n\nA run did this.\n'));
    // A commit that leaves the specification exactly as it found it proposes nothing.
    ws.git('checkout', '-q', '-b', 'nothing');
    ws.git('commit', '-q', '--allow-empty', '-m', 'nothing');
    ws.git('checkout', '-q', 'main');
    // A tag of the same name must not change how the branch is named here.
    ws.git('update-ref', 'refs/tags/feature', initial);

    const list = await listBranches(ws.ctx);
    expect(list.map((b) => b.name)).toEqual(['feature']);
    expect(list[0]).toMatchObject({ base: initial, specFiles: 1, tip: ws.git('rev-parse', 'refs/heads/feature') });
    expect(list[0].tipAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('takes the merge base with the author’s current commit, not where the branch was made', async () => {
    const ws = setup();
    const initial = ws.git('rev-parse', 'HEAD');
    onBranch(ws, 'early', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Build it early.')));
    ws.write('spec/02-other.md', '# Other\n\nThe author’s later edit.\n');
    commit(ws, 'later work');

    const [early] = await listBranches(ws.ctx);
    expect(early.name).toBe('early');
    expect(early.base).toBe(initial);
  });

  it('answers an empty list in a folder that is not a git repository', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'sakuban-plain-'));
    const home = mkdtempSync(join(tmpdir(), 'sakuban-home-'));
    cleanups.push(() => {
      rmSync(folder, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    });
    expect(await listBranches(createContext(folder, { home }))).toEqual([]);
  });
});

describe('branch proposals', () => {
  it('gives each specification file as the branch has it, beside the version it left', async () => {
    const ws = setup();
    const initial = ws.git('rev-parse', 'HEAD');
    const branchText = INTRO.replace('Build a feature.', 'Build a feature, from the branch.');
    const added = '# Added\n\nFrom the branch.\n';
    onBranch(ws, 'feature', () => {
      ws.write('spec/01-intro.md', branchText);
      ws.write('spec/03-added.md', added);
      ws.git('rm', '-q', 'spec/02-other.md');
    });
    const tip = ws.git('rev-parse', 'feature');
    // The author edits the same chapter after the branch left; the base stays the merge base.
    ws.write('spec/01-intro.md', INTRO.replace('Nothing else.', 'Nothing else, on main.'));
    commit(ws, 'author work');

    const result = await branchProposals(ws.ctx, 'feature');
    expect(result.branch).toBe('feature');
    expect(result.base).toBe(initial);
    expect(result.tip).toBe(tip);
    const byPath = new Map(result.files.map((file) => [file.path, file]));
    expect(byPath.get('01-intro.md')).toEqual({ path: '01-intro.md', base: INTRO, proposed: branchText });
    expect(byPath.get('03-added.md')).toEqual({ path: '03-added.md', base: null, proposed: added });
    expect(byPath.get('02-other.md')).toMatchObject({ base: expect.stringContaining('# Other'), proposed: null });
    expect(result.decisions).toEqual({});
  });

  it('reports a renamed chapter as the old one going and the new one arriving', async () => {
    const ws = setup();
    onBranch(ws, 'renamed', () => ws.git('mv', 'spec/02-other.md', 'spec/03-other.md'));
    const result = await branchProposals(ws.ctx, 'renamed');
    expect(result.files.map((file) => [file.path, file.base === null, file.proposed === null])).toEqual([
      ['02-other.md', false, true],
      ['03-other.md', true, false],
    ]);
  });

  it('refuses branch names git would not accept, including one that starts with a dash', async () => {
    const ws = setup();
    onBranch(ws, 'feature', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Changed.')));
    for (const bad of ['', '-feature', 'a..b', 'has space', 'HEAD', 'a\nb', 42, null]) {
      await expect(branchProposals(ws.ctx, bad)).rejects.toMatchObject({ status: 400 });
    }
    await expect(decideBranchProposal(ws.ctx, { branch: '-feature', key: 'k', decision: null })).rejects.toMatchObject({ status: 400 });
    expect(existsSync(join(ws.ctx.stateDir, 'branch-decisions.json'))).toBe(false);
  });

  it('answers 404 for a name that is valid but not a branch here', async () => {
    const ws = setup();
    await expect(branchProposals(ws.ctx, 'nowhere')).rejects.toMatchObject({ status: 404 });
  });
});

describe('decisions on a branch’s proposals', () => {
  it('records, replaces and forgets a decision in the author’s folder', async () => {
    const ws = setup();
    onBranch(ws, 'feature', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Changed.')));
    const key = '01-intro.md#goals';

    expect((await decideBranchProposal(ws.ctx, { branch: 'feature', key, decision: 'accepted' })).decisions).toEqual({ [key]: 'accepted' });
    const file = join(ws.ctx.stateDir, 'branch-decisions.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ feature: { [key]: 'accepted' } });
    // The author's own folder, never the workspace the branch came from.
    expect(existsSync(join(ws.root, '.sakuban', 'branch-decisions.json'))).toBe(false);

    // A server started again reads them back.
    expect((await branchProposals(ws.newContext(), 'feature')).decisions).toEqual({ [key]: 'accepted' });

    await decideBranchProposal(ws.ctx, { branch: 'feature', key, decision: 'declined' });
    expect((await branchProposals(ws.ctx, 'feature')).decisions).toEqual({ [key]: 'declined' });
    expect((await decideBranchProposal(ws.ctx, { branch: 'feature', key, decision: null })).decisions).toEqual({});
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({});
  });

  it('keeps decisions apart by branch and refuses malformed ones', async () => {
    const ws = setup();
    onBranch(ws, 'one', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'One.')));
    onBranch(ws, 'two', () => ws.write('spec/02-other.md', '# Other\n\nTwo.\n'));
    await decideBranchProposal(ws.ctx, { branch: 'one', key: '01-intro.md#goals', decision: 'accepted' });
    await decideBranchProposal(ws.ctx, { branch: 'two', key: '02-other.md#other', decision: 'declined' });
    expect((await branchProposals(ws.ctx, 'one')).decisions).toEqual({ '01-intro.md#goals': 'accepted' });
    expect((await branchProposals(ws.ctx, 'two')).decisions).toEqual({ '02-other.md#other': 'declined' });

    await expect(decideBranchProposal(ws.ctx, { branch: 'one', key: '', decision: 'accepted' })).rejects.toMatchObject({ status: 400 });
    await expect(decideBranchProposal(ws.ctx, { branch: 'one', key: 'k', decision: 'maybe' })).rejects.toMatchObject({ status: 400 });
    await expect(decideBranchProposal(ws.ctx, { branch: 'one', key: 7, decision: 'accepted' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('branch routes', () => {
  it('serve the list, one branch’s proposals and a decision', async () => {
    const ws = setup();
    onBranch(ws, 'feature', () => ws.write('spec/01-intro.md', INTRO.replace('Build a feature.', 'Changed.')));
    const base = await serve(ws);

    const list = await call(base, 'GET', '/api/branches');
    expect(list.status).toBe(200);
    expect(list.data.map((b: { name: string }) => b.name)).toEqual(['feature']);

    const one = await call(base, 'GET', '/api/branches/proposals?branch=feature');
    expect(one.status).toBe(200);
    expect(one.data).toMatchObject({ branch: 'feature', decisions: {} });
    expect(one.data.files[0].path).toBe('01-intro.md');

    const decided = await call(base, 'POST', '/api/branches/proposals', { branch: 'feature', key: '01-intro.md#goals', decision: 'declined' });
    expect(decided.status).toBe(200);
    expect(decided.data.decisions).toEqual({ '01-intro.md#goals': 'declined' });

    expect((await call(base, 'GET', '/api/branches/proposals?branch=-feature')).status).toBe(400);
    expect((await call(base, 'GET', '/api/branches/proposals')).status).toBe(400);
  });
});
