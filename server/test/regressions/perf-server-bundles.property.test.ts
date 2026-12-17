import { execFileSync } from 'node:child_process';
import { copyFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'bun:test';
import fc from 'fast-check';
import type { Run } from '../../../src/core/types.ts';
import { repoInfo } from '../../git.ts';
import { collectPlace, makePlace } from '../../runs/places.ts';
import { FIXTURES, makeWorkspace } from '../helpers.ts';

const MiB = 1024 * 1024;

async function roundTrip(files: Uint8Array[], size = 0) {
  const ws = makeWorkspace();
  try {
    const docker = join(ws.home, 'docker');
    copyFileSync(join(FIXTURES, 'bin', 'bundle-docker'), docker);
    ws.ctx.user.container.docker = docker;
    const branch = 'round-trip';
    ws.git('checkout', '-qb', branch);
    if (size) {
      execFileSync('dd', ['if=/dev/urandom', 'of=payload', 'bs=1048576', `count=${size}`], { cwd: ws.root, stdio: 'ignore' });
    }
    for (const [index, data] of files.entries()) {
      writeFileSync(join(ws.root, `file-${index}`), data);
      ws.git('add', '-A');
      ws.git('commit', '-qm', `commit ${index}`);
    }
    const head = ws.git('rev-parse', 'HEAD');
    ws.git('checkout', '-q', '-');
    const run = { id: '20261217-123456789-abc123', branch, agentLabel: 'Pi' } as Run;
    const repo = (await repoInfo(ws.root))!;
    const before = process.memoryUsage().rss;
    let peak = before;
    const sample = () => { peak = Math.max(peak, process.memoryUsage().rss); };
    const timer = setInterval(sample, 5);
    try {
      const isolation = await makePlace(ws.ctx, repo, run, 'container', 'pi', sample);
      expect(statSync(join(ws.home, 'base.bundle')).size).toBeGreaterThan(size * MiB);
      ws.git('branch', '-f', branch, 'HEAD');
      const collected = await collectPlace(ws.ctx, repo, run, isolation);
      expect(collected.head).toBe(head);
      expect(ws.git('rev-parse', branch)).toBe(head);
      sample();
      expect(readdirSync(ws.ctx.stateDir).filter(name => name.startsWith('bundle-'))).toEqual([]);
      return peak - before;
    } finally {
      clearInterval(timer);
    }
  } finally {
    ws.cleanup();
  }
}

it('preserves the exact branch through container creation and collection', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.uint8Array({ maxLength: 8192 }), { minLength: 1, maxLength: 3 }), async files => {
    await roundTrip(files);
  }), { numRuns: 5 });
});

it('keeps server RSS independent of bundle size', async () => {
  const small = await roundTrip([new Uint8Array()], 1);
  const large = await roundTrip([new Uint8Array()], 64);
  expect(large - small).toBeLessThan(24 * MiB);
}, 60000);
