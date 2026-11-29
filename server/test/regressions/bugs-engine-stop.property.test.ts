// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunEngine, processAlive } from '../../runs/engine.ts';
import { finished, makeWorkspace, waitFor, type TestWorkspace } from '../helpers.ts';

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const LINGERING = [
  "const { spawn } = require('child_process');",
  "const fs = require('fs');",
  "const leftover = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); require('fs').writeFileSync('helper.ready', ''); setInterval(() => {}, 250);\"], { stdio: 'ignore' });",
  "fs.writeFileSync('leftover.pid', String(leftover.pid));",
  "const until = Date.now() + 3000;",
  "while (!fs.existsSync('helper.ready') && Date.now() < until) {}",
  'leftover.unref();',
  "process.stdout.write('started a helper and left it running\\n');",
].join('');

describe('harden the run engine after review (834f4f6)', () => {
  it('kills what is left in the group after the grace period when the run is finalised', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        for (const graceMs of [200, 400]) {
          const ws: TestWorkspace = makeWorkspace({
            agents: {
              lingering: {
                label: 'Lingering',
                command: [process.execPath, '-e', LINGERING],
                prompt: 'stdin',
                parser: 'text',
                models: ['only'],
              },
            },
          });
          cleanups.push(ws.cleanup);
          const engine = await createRunEngine(ws.ctx, { pollMs: 30, killGraceMs: graceMs });
          cleanups.push(() => engine.close());
          const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'lingering', model: 'only' }] });
          const pidFile = join(run.worktreePath!, 'leftover.pid');
          await waitFor(() => existsSync(pidFile), 'the helper to write its pid');
          const pid = Number(readFileSync(pidFile, 'utf8'));
          cleanups.push(() => {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {}
          });
          const end = await waitFor(() => finished(engine.get(run.id)), 'the run to end');
          expect(end.status).toBe('succeeded');
          await waitFor(() => !processAlive(pid, null), 'the helper to be killed after the grace period', graceMs + 3000);
          expect(processAlive(pid, null)).toBe(false);
          await engine.close();
        }
      }),
      { numRuns: 1 }
    );
  }, 30_000);
});
