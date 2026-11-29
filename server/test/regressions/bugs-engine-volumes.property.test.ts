// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyUsage, type Run, type RunIsolation } from '../../../src/core/types.ts';
import { repoInfo } from '../../git.ts';
import { dockerProgram } from '../../isolation.ts';
import { makePlace, placeExists, placeName, preparePlace, removePlace } from '../../runs/places.ts';
import { makeWorkspace, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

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

describe.skipIf(!withDocker)('a container run refuses a volume that is gone or does not hold its work (945aa75, 2e7b119)', () => {
  const docker = withDocker ? dockerProgram({ user: { container: { docker: null } } } as never)! : '';
  const inside = (volume: string, script: string) =>
    execFileSync(
      docker,
      ['run', '--rm', '--network', 'none', '--user', '1000:1000', '-e', 'HOME=/tmp', '-v', `${volume}:/work`, '--entrypoint', 'sh', 'node:24-bookworm', '-c', script],
      { stdio: 'ignore', timeout: 120_000 }
    );
  const containerName = (volume: string) => execFileSync(docker, ['ps', '-a', '--filter', `name=^${volume}$`, '--format', '{{.Names}}'], { encoding: 'utf8' }).trim();

  it('accepts a volume exactly when the run’s base commit is in the history of its HEAD, and leaves behind only a clone that may be the run’s work', async () => {
    const extra = fc.integer({ min: 0, max: 2 });
    let n = 0;
    await fc.assert(
      fc.asyncProperty(extra, async (commits) => {
        for (const kind of ['gone', 'no-clone', 'same-branch', 'other-branch', 'unrelated']) {
          n++;
          const ws = makeWorkspace();
          cleanups.push(ws.cleanup);
          const id = `20261119-${String(Date.now()).slice(-9)}-${`${n}`.padStart(6, '0')}`;
          const run = runOf(ws, id);
          const repo = (await repoInfo(ws.root))!;
          const isolation = (await makePlace(ws.ctx, repo, run, 'container', 'pi', () => {})) as Extract<RunIsolation, { mode: 'container' }>;
          cleanups.push(() => removePlace(ws.ctx, isolation).catch(() => undefined));
          run.isolation = isolation;
          const volume = placeName(id);
          if (kind === 'gone') await removePlace(ws.ctx, isolation);
          if (kind === 'no-clone') inside(volume, 'rm -rf /work/repo');
          if (kind === 'same-branch') {
            for (let i = 0; i < commits; i++) inside(volume, `git -C /work/repo -c user.name=a -c user.email=a@e commit -q --allow-empty -m same${i}`);
        }
        if (kind === 'other-branch') {
          inside(volume, 'git -C /work/repo checkout -q -b elsewhere');
          for (let i = 0; i < commits; i++) inside(volume, `git -C /work/repo -c user.name=a -c user.email=a@e commit -q --allow-empty -m other${i}`);
        }
        if (kind === 'unrelated') {
          inside(volume, 'rm -rf /work/repo && git init -q /work/repo && git -C /work/repo -c user.name=a -c user.email=a@e commit -q --allow-empty -m unrelated');
        }
        if (kind === 'gone') {
          await expect(preparePlace(ws.ctx, repo, run, run.isolation!, '/usr/local/bin/pi', '')).rejects.toThrow(/volume has been removed/);
          expect(containerName(volume)).toBe('');
          return;
        }
        const holds = kind === 'same-branch' || kind === 'other-branch';
        if (holds) {
          const launch = await preparePlace(ws.ctx, repo, run, run.isolation!, '/usr/local/bin/pi', '');
          expect(launch.env.SAKUBAN_TOOLS_CONTAINER).toBeTruthy();
        } else {
          await expect(preparePlace(ws.ctx, repo, run, run.isolation!, '/usr/local/bin/pi', '')).rejects.toThrow(
            kind === 'no-clone' ? /volume is empty/ : /does not hold the run’s work/
          );
          expect(containerName(volume)).toBe('');
        }
        expect(await placeExists(ws.ctx, run.isolation!)).toBe(kind !== 'no-clone');
        await removePlace(ws.ctx, isolation);
        }
      }),
      { numRuns: 1 }
    );
  }, 5 * 60_000);
});
