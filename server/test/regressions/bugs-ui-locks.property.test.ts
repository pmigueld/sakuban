// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { ensureDataDir } from '../../context.ts';
import { RunEngine } from '../../runs/engine.ts';
import { watchSpec } from '../../workspace.ts';
import { makeWorkspace } from '../helpers.ts';

vi.setConfig({ testTimeout: 30_000 });

const readArb = fc.constantFrom('passive', 'active');

describe('the first card keeps where the author was going (781dab3)', () => {
  it('never takes the run lock on a passive read by a server that does not own it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(readArb, { minLength: 1, maxLength: 4 }), async (reads) => {
        const workspace = makeWorkspace();
        const ctx = workspace.newContext();
        ensureDataDir(ctx);
        const engine = new RunEngine(ctx);
        try {
          for (const read of reads) {
            const wasOwner = engine.isOwner;
            const availability = await engine.availability(null, read === 'passive' ? { passive: true } : {});
            if (read === 'passive' && !wasOwner) {
              expect(engine.isOwner).toBe(false);
              expect(availability.available).toBe(false);
            }
            if (read === 'active') expect(engine.isOwner).toBe(true);
          }
        } finally {
          await engine.close();
          workspace.cleanup();
        }
      }),
      { numRuns: 8 }
    );
  });

  it('takes the lock on the first read of a workspace, and stands by on every later scan', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('open', 'flush', 'tick'),
        fc.array(fc.constantFrom('open', 'flush', 'tick'), { maxLength: 4 }),
        async (first, rest) => {
          const workspace = makeWorkspace();
          const calls: Array<boolean | undefined> = [];
          const availability = workspace.ctx.runsAvailability;
          workspace.ctx.runsAvailability = async (repo, options) => {
            calls.push(options?.passive);
            return availability(repo, options);
          };
          const watcher = await watchSpec(workspace.ctx);
          let seen = false;
          try {
            for (const mode of [first, ...rest]) {
              const start = calls.length;
              if (mode === 'open') await watcher.open();
              else if (mode === 'flush') await watcher.flush();
              else await watcher.tick();
              for (const passive of calls.slice(start)) {
                if (mode === 'open') expect(passive).toBe(false);
                else if (mode === 'flush') expect(passive).toBe(seen);
                else expect(passive).toBe(true);
              }
              if (mode === 'open' || mode === 'flush') seen = true;
            }
          } finally {
            watcher.close();
            workspace.cleanup();
          }
        }
      ),
      { numRuns: 8 }
    );
  });
});
