/**
 * An isolated run's place: names, the hosts a sandbox may not reach, and, where Docker is running,
 * a container run's whole life against the real thing, including an agent that tries to make the
 * author's machine run something.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Run, RunIsolation } from '../../src/core/types.ts';
import { emptyUsage } from '../../src/core/types.ts';
import { repoInfo } from '../git.ts';
import { dockerProgram } from '../isolation.ts';
import { collectPlace, hostOf, leftoversMessage, makePlace, placeExists, placeName, preparePlace, remoteHosts, removePlace } from '../runs/places.ts';
import { makeWorkspace, type TestWorkspace } from './helpers.ts';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('names', () => {
  it('names a place after its run, and refuses anything that is not a run id', () => {
    expect(placeName('20261119-123456789-abc123')).toBe('sakuban-20261119-123456789-abc123');
    expect(() => placeName('../x')).toThrow();
    expect(() => placeName('20261119-123456789-ABC123; rm -rf /')).toThrow();
  });

  it('writes the same message on a commit made inside as on one made in a worktree', () => {
    const message = leftoversMessage({ id: 'r1', agentLabel: 'Pi', sectionRef: 'a#b', revision: 'abc', model: 'm', resolvedModel: null } as Run);
    expect(message).toContain('Sakuban: work Pi left uncommitted');
    expect(message).toContain('Sakuban-Run: r1\nSakuban-Section: a#b\nSakuban-Revision: abc\nSakuban-Model: m');
  });
});

describe('the hosts a sandbox may not reach', () => {
  it('reads the host from every form of remote URL', () => {
    expect(hostOf('https://github.com/me/repo.git')).toBe('github.com');
    expect(hostOf('https://user:token@gitlab.example.com/me/repo.git')).toBe('gitlab.example.com');
    expect(hostOf('ssh://git@git.example.org:2222/me/repo.git')).toBe('git.example.org');
    expect(hostOf('git@bitbucket.org:me/repo.git')).toBe('bitbucket.org');
    // A local path or a bare name is not a host anyone can push to over the network.
    expect(hostOf('/srv/repos/me.git')).toBeNull();
    expect(hostOf('../other')).toBeNull();
    expect(hostOf('file:///srv/repos/me.git')).toBeNull();
  });

  it('blocks every remote of the repository, and GitHub always', async () => {
    const ws = makeWorkspace();
    cleanups.push(ws.cleanup);
    expect(await remoteHosts(ws.root)).toEqual(['github.com']);
    ws.git('remote', 'add', 'origin', 'git@gitlab.example.com:me/repo.git');
    ws.git('remote', 'add', 'mirror', 'https://codeberg.org/me/repo.git');
    expect(await remoteHosts(ws.root)).toEqual(['codeberg.org', 'github.com', 'gitlab.example.com']);
  });
});

// ───────────────────────────── With Docker ─────────────────────────────

function dockerRunning(): boolean {
  const docker = dockerProgram({ user: { container: { docker: null } } } as never);
  if (!docker) return false;
  try {
    execFileSync(docker, ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore', timeout: 10_000 });
    execFileSync(docker, ['image', 'inspect', 'node:24-bookworm'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

const withDocker = dockerRunning();

function runOf(ws: TestWorkspace, id: string): Run {
  const branch = `sakuban/intro-${id}`;
  const worktreePath = join(ws.ctx.worktreeDir, id);
  mkdirSync(ws.ctx.worktreeDir, { recursive: true });
  ws.git('worktree', 'add', '-q', '-b', branch, worktreePath, 'HEAD');
  return {
    id,
    sectionRef: '01-intro#intro',
    sectionTitle: 'Intro',
    scope: 'slice',
    coveredRefs: [],
    agentId: 'pi',
    agentLabel: 'Pi',
    agentVersion: null,
    model: 'fake',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    continuation: null,
    revision: 'rev',
    contextChars: 0,
    contextTokensEstimate: 0,
    contextParts: [],
    status: 'running',
    endReason: null,
    createdAt: '',
    startedAt: null,
    finishedAt: null,
    startCommit: ws.git('rev-parse', 'HEAD'),
    startBranch: 'main',
    baseCommit: ws.git('rev-parse', 'HEAD'),
    branch,
    worktreePath,
    worktreeRemoved: false,
    usage: emptyUsage(),
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
  };
}

describe.skipIf(!withDocker)('a container run, with Docker', () => {
  const docker = withDocker ? dockerProgram({ user: { container: { docker: null } } } as never)! : '';
  const inside = (container: string, script: string) => execFileSync(docker, ['exec', '-i', container, 'sh', '-c', script], { encoding: 'utf8' });
  const markers = join(tmpdir(), `sakuban-places-${process.pid}`);
  afterAll(() => {
    for (const name of ['fsmonitor', 'hook', 'filter']) expect(existsSync(`${markers}-${name}`)).toBe(false);
  });

  it(
    'clones the branch into a volume, runs nothing of the author’s machine, and brings the work back as checked objects',
    async () => {
      const ws = makeWorkspace();
      cleanups.push(ws.cleanup);
      const id = `20261119-${String(Date.now()).slice(-9)}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
      const run = runOf(ws, id);
      const repo = (await repoInfo(ws.root))!;
      const said: string[] = [];

      const isolation = (await makePlace(ws.ctx, repo, run, 'container', 'pi', (text) => said.push(text))) as Extract<RunIsolation, { mode: 'container' }>;
      cleanups.push(() => removePlace(ws.ctx, isolation));
      expect(isolation).toEqual({ mode: 'container', volume: placeName(id), image: 'node:24-bookworm' });
      expect(await placeExists(ws.ctx, isolation)).toBe(true);
      run.isolation = isolation;

      const launch = await preparePlace(ws.ctx, repo, run, isolation, '/usr/local/bin/pi', '');
      expect(launch.isolation).toMatchObject({ mode: 'container' });
      expect(readFileSync((launch.isolation as { extensionFile: string }).extensionFile, 'utf8')).toContain('SAKUBAN_TOOLS_CONTAINER');
      expect(launch.wrap(['pi', '--mode', 'json'])).toEqual(['/usr/local/bin/pi', '--mode', 'json']);
      const container = launch.env.SAKUBAN_TOOLS_CONTAINER;

      // What the container is: no network, an ordinary user, the branch checked out, nothing of the machine.
      const facts = inside(
        container,
        'echo "user=$(id -u) branch=$(git rev-parse --abbrev-ref HEAD) remotes=$(git remote | wc -l)"; ls /sys/class/net | tr "\\n" " "; echo; ls /Users 2>/dev/null | wc -l'
      );
      expect(facts).toContain(`user=1000 branch=${run.branch} remotes=0`);
      expect(facts).not.toMatch(/eth0/);
      expect(facts.trim().endsWith('0')).toBe(true);

      // The agent: one commit, one file left uncommitted, and settings that would run programs
      // on whatever machine ran git in this folder.
      inside(
        container,
        [
          'set -e',
          'echo "export const done = true;" > src/feature.js',
          'git add src/feature.js && git -c user.name=agent -c user.email=a@example.com commit -q -m "agent: feature"',
          'echo leftover > src/left.txt',
          `git config core.fsmonitor "touch ${markers}-fsmonitor"`,
          `mkdir -p .git/hooks && printf '#!/bin/sh\\ntouch ${markers}-hook\\n' > .git/hooks/reference-transaction && chmod +x .git/hooks/reference-transaction`,
          `git config filter.evil.clean "touch ${markers}-filter" && echo "*.txt filter=evil" > .gitattributes`,
        ].join('\n')
      );

      const { head, committed } = await collectPlace(ws.ctx, repo, run, isolation);
      expect(committed).toBe(true);
      // The worktree, which only Sakuban writes in, now holds the agent's work, on the run's branch.
      expect(ws.git('rev-parse', `refs/heads/${run.branch}`)).toBe(head);
      expect(readFileSync(join(run.worktreePath!, 'src/feature.js'), 'utf8')).toContain('done = true');
      expect(readFileSync(join(run.worktreePath!, 'src/left.txt'), 'utf8')).toBe('leftover\n');
      const log = ws.git('log', '--format=%s%n%b', `${run.baseCommit}..${head}`);
      expect(log).toContain('agent: feature');
      expect(log).toContain(`Sakuban-Run: ${id}`);
      // The container is gone, the volume stays for a continuation, and no fetch ref is left over.
      expect(() => execFileSync(docker, ['inspect', container], { stdio: 'ignore' })).toThrow();
      expect(await placeExists(ws.ctx, isolation)).toBe(true);
      expect(ws.git('for-each-ref', 'refs/sakuban/')).toBe('');

      await removePlace(ws.ctx, isolation);
      expect(await placeExists(ws.ctx, isolation)).toBe(false);
    },
    5 * 60_000
  );
});

describe.skipIf(!withDocker)('a container run whose volume is gone, with Docker', () => {
  const docker = withDocker ? dockerProgram({ user: { container: { docker: null } } } as never)! : '';
  const newRunId = () => `20261119-${String(Date.now()).slice(-9)}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
  /** The names of containers and volumes of this name that Docker still has. */
  const leftovers = (name: string) => ({
    containers: execFileSync(docker, ['ps', '-a', '--filter', `name=^${name}$`, '--format', '{{.Names}}'], { encoding: 'utf8' }).trim(),
    volumes: execFileSync(docker, ['volume', 'ls', '-q', '--filter', `name=^${name}$`], { encoding: 'utf8' }).trim(),
  });

  it(
    'refuses to start when the volume was removed after the run was made, and leaves no volume of that name',
    async () => {
      const ws = makeWorkspace();
      cleanups.push(ws.cleanup);
      const id = newRunId();
      const run = runOf(ws, id);
      const repo = (await repoInfo(ws.root))!;
      const isolation = (await makePlace(ws.ctx, repo, run, 'container', 'pi', () => {})) as Extract<RunIsolation, { mode: 'container' }>;
      cleanups.push(() => removePlace(ws.ctx, isolation));
      run.isolation = isolation;
      await removePlace(ws.ctx, isolation);

      await expect(preparePlace(ws.ctx, repo, run, isolation, '/usr/local/bin/pi', '')).rejects.toThrow('the run’s volume has been removed');
      expect(await placeExists(ws.ctx, isolation)).toBe(false);
      expect(leftovers(isolation.volume)).toEqual({ containers: '', volumes: '' });
    },
    2 * 60_000
  );

  it(
    'refuses a volume that is there but holds no clone, and removes it rather than run the agent on nothing',
    async () => {
      const ws = makeWorkspace();
      cleanups.push(ws.cleanup);
      const id = newRunId();
      const run = runOf(ws, id);
      const repo = (await repoInfo(ws.root))!;
      const name = placeName(id);
      execFileSync(docker, ['volume', 'create', name], { stdio: 'ignore' });
      cleanups.push(() => removePlace(ws.ctx, { mode: 'container', volume: name, image: 'node:24-bookworm' }));
      run.isolation = { mode: 'container', volume: name, image: 'node:24-bookworm' };

      await expect(preparePlace(ws.ctx, repo, run, run.isolation, '/usr/local/bin/pi', '')).rejects.toThrow('does not hold the run’s work');
      expect(leftovers(name)).toEqual({ containers: '', volumes: '' });
    },
    2 * 60_000
  );

  it(
    'accepts a clone the agent moved to another branch, refuses one that is not the run’s, and keeps that volume',
    async () => {
      const ws = makeWorkspace();
      cleanups.push(ws.cleanup);
      const id = newRunId();
      const run = runOf(ws, id);
      const repo = (await repoInfo(ws.root))!;
      const isolation = (await makePlace(ws.ctx, repo, run, 'container', 'pi', () => {})) as Extract<RunIsolation, { mode: 'container' }>;
      cleanups.push(() => removePlace(ws.ctx, isolation));
      run.isolation = isolation;
      execFileSync(
        docker,
        ['run', '--rm', '--network', 'none', '--user', '1000:1000', '-e', 'HOME=/tmp', '-v', `${isolation.volume}:/work`, '--entrypoint', 'git', isolation.image, '-C', '/work/repo', 'checkout', '-q', '-b', 'elsewhere'],
        { stdio: 'ignore' }
      );
      // What is brought out is HEAD, so a branch the agent switched to is still the run's work.
      const launch = await preparePlace(ws.ctx, repo, run, isolation, '/usr/local/bin/pi', '');
      expect(launch.env.SAKUBAN_TOOLS_CONTAINER).toBeTruthy();

      // A clone with none of the run's history is not its work.
      execFileSync(
        docker,
        [
          'run', '--rm', '--network', 'none', '--user', '1000:1000', '-e', 'HOME=/tmp', '-v', `${isolation.volume}:/work`, '--entrypoint', 'sh', isolation.image, '-c',
          'rm -rf /work/repo && git init -q /work/repo && git -C /work/repo -c user.name=x -c user.email=x@example.invalid commit -q --allow-empty -m other',
        ],
        { stdio: 'ignore' }
      );
      await expect(preparePlace(ws.ctx, repo, run, isolation, '/usr/local/bin/pi', '')).rejects.toThrow('does not hold the run’s work');
      expect(await placeExists(ws.ctx, isolation)).toBe(true);
      expect(leftovers(isolation.volume).containers).toBe('');
    },
    2 * 60_000
  );
});
