// @vitest-environment node
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SchedulerLike = {
  scheduleFunction: <A extends unknown[], R>(task: (...args: A) => R | Promise<R>) => (...args: A) => Promise<R>;
};

const control = vi.hoisted(() => ({
  scheduler: null as SchedulerLike | null,
  before: null as null | ((name: string, args: unknown[]) => void),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const wrapped: Record<string, unknown> = { ...actual };
  const names = ['chmod', 'link', 'mkdir', 'readFile', 'readdir', 'realpath', 'rename', 'rm', 'stat', 'writeFile'] as const;
  for (const name of names) {
    const real = actual[name] as unknown as (...args: unknown[]) => Promise<unknown>;
    wrapped[name] = (...args: unknown[]) => {
      control.before?.(name, args);
      const started = real(...args);
      started.catch(() => {});
      const scheduler = control.scheduler;
      if (!scheduler) return started;
      return scheduler.scheduleFunction(() => started)();
    };
  }
  return wrapped;
});

import { hashText } from '../../../src/core/hash.ts';
import type { ServerEvent } from '../../../src/core/types.ts';
import { readQueue, WHILE_SAVING } from '../../incoming/queue.ts';
import { deleteSpecFile, writeSpecFile } from '../../workspace.ts';
import { INTRO, makeWorkspace, type TestWorkspace } from '../helpers.ts';

const CHAPTER = '01-intro.md';

describe('a program that writes while Sakuban saves', () => {
  let ws: TestWorkspace;

  beforeEach(() => {
    control.before = null;
    control.scheduler = null;
    ws = makeWorkspace();
  });

  afterEach(() => {
    control.before = null;
    control.scheduler = null;
    ws.cleanup();
  });

  const realTarget = () => join(realpathSync.native(ws.root), 'spec', CHAPTER);

  it('keeps the text it wrote in place after the check, and still writes the author’s text', async () => {
    const outside = `${INTRO}A program got here first.\n`;
    const mine = `${INTRO}The author's save.\n`;
    let fired = false;
    control.before = (name, args) => {
      if (name !== 'rename' || fired) return;
      fired = true;
      writeFileSync(args[1] as string, outside);
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ path: CHAPTER, base: INTRO, proposed: outside, who: WHILE_SAVING })]);
  });

  it('keeps the text it put there by renaming over the chapter after the check', async () => {
    const outside = `${INTRO}Renamed over the chapter.\n`;
    const mine = `${INTRO}The author's save.\n`;
    let linked: string | null = null;
    let fired = false;
    control.before = (name, args) => {
      if (name === 'link') {
        linked = args[0] as string;
        return;
      }
      if (name !== 'stat' || fired || linked === null || args[0] !== linked) return;
      fired = true;
      const incoming = join(dirname(linked), '.outside-probe.tmp');
      writeFileSync(incoming, outside);
      renameSync(incoming, linked);
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ base: INTRO, proposed: outside, who: WHILE_SAVING })]);
  });

  it('queues a chapter a program created while Sakuban was creating it', async () => {
    const outside = '# New\n\nFrom a program.\n';
    const mine = '# New\n\nThe author.\n';
    const target = join(realpathSync.native(ws.root), 'spec', '03-new.md');
    let fired = false;
    control.before = (name) => {
      if (name !== 'writeFile' || fired) return;
      fired = true;
      writeFileSync(target, outside);
    };

    const written = await writeSpecFile(ws.ctx, '03-new.md', mine, null);

    expect(written.content).toBe(mine);
    expect(existsSync(target)).toBe(true);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ path: '03-new.md', base: null, proposed: outside, who: WHILE_SAVING })]);
  });

  it('queues the text a program wrote between the check and the removal of the chapter', async () => {
    const outside = `${INTRO}Written before the removal.\n`;
    let fired = false;
    control.before = (name, args) => {
      if (name !== 'rm' || fired) return;
      fired = true;
      writeFileSync(args[0] as string, outside);
    };

    await deleteSpecFile(ws.ctx, CHAPTER, hashText(INTRO));

    expect(existsSync(realTarget())).toBe(false);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ path: CHAPTER, base: INTRO, proposed: outside, who: WHILE_SAVING })]);
  });

  it('queues a removal when a program deletes the chapter between the check and holding it', async () => {
    const mine = `${INTRO}The author's save.\n`;
    let fired = false;
    control.before = (name, args) => {
      if (name !== 'link' || fired) return;
      fired = true;
      unlinkSync(args[0] as string);
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ path: CHAPTER, base: INTRO, proposed: null, who: WHILE_SAVING })]);
  });

  it('queues a removal when the chapter is unlinked between the stat and the read that follows it', async () => {
    const outside = `${INTRO}A file renamed over the chapter.\n`;
    const mine = `${INTRO}The author's save.\n`;
    let linked: string | null = null;
    let swapped = false;
    let fired = false;
    control.before = (name, args) => {
      if (name === 'link') {
        linked = args[0] as string;
        return;
      }
      if (linked === null) return;
      if (name === 'stat' && !swapped && args[0] === linked) {
        swapped = true;
        const incoming = join(dirname(linked), '.outside-probe.tmp');
        writeFileSync(incoming, outside);
        renameSync(incoming, linked);
        return;
      }
      if (name === 'readFile' && swapped && !fired && args[0] === linked) {
        fired = true;
        unlinkSync(linked);
      }
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ path: CHAPTER, base: INTRO, proposed: null, who: WHILE_SAVING })]);
  });

  it('keeps the save when the queue cannot be written, and tells the page with the text kept beside it', async () => {
    const outside = `${INTRO}A program got here first.\n`;
    const mine = `${INTRO}The author's save.\n`;
    mkdirSync(ws.ctx.stateDir, { recursive: true });
    writeFileSync(join(ws.ctx.stateDir, 'incoming'), 'not a folder');
    const events: ServerEvent[] = [];
    ws.ctx.bus.subscribe((event) => events.push(event));
    let fired = false;
    control.before = (name, args) => {
      if (name !== 'rename' || fired) return;
      fired = true;
      writeFileSync(args[1] as string, outside);
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([]);
    const lost = events.find((event) => event.type === 'incoming-lost') as Extract<ServerEvent, { type: 'incoming-lost' }> | undefined;
    expect(lost).toMatchObject({ path: CHAPTER });
    expect(lost?.rescuedPath).not.toBeNull();
    expect(readFileSync(lost!.rescuedPath!, 'utf8')).toBe(outside);
  });

  it('does not write a change larger than the queue holds, and tells the page what it kept instead', async () => {
    const outside = `${INTRO}${'x'.repeat(2 * 1024 * 1024)}\n`;
    const mine = `${INTRO}The author's save.\n`;
    const events: ServerEvent[] = [];
    ws.ctx.bus.subscribe((event) => events.push(event));
    let fired = false;
    control.before = (name, args) => {
      if (name !== 'rename' || fired) return;
      fired = true;
      writeFileSync(args[1] as string, outside);
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([]);
    const lost = events.find((event) => event.type === 'incoming-lost') as Extract<ServerEvent, { type: 'incoming-lost' }> | undefined;
    expect(lost?.reason).toMatch(/larger than the 2 MiB/);
    expect(lost?.rescuedPath).not.toBeNull();
    expect(readFileSync(lost!.rescuedPath!, 'utf8')).toBe(outside);
  });

  it('leaves a write that lands after Sakuban’s rename on disk, with nothing to queue', async () => {
    const mine = `${INTRO}The author's save.\n`;
    const outside = `${INTRO}Later than the save.\n`;
    await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));
    writeFileSync(realTarget(), outside);
    expect(readFileSync(realTarget(), 'utf8')).toBe(outside);
    expect(readQueue(ws.ctx)).toEqual([]);
  });

  it('refuses a stale base with the current chapter, and queues nothing', async () => {
    const outside = `${INTRO}Written before the save.\n`;
    const mine = `${INTRO}The author's save.\n`;
    writeFileSync(realTarget(), outside);
    await expect(writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO))).rejects.toMatchObject({ status: 409, body: { error: 'conflict' } });
    expect(readFileSync(realTarget(), 'utf8')).toBe(outside);
    expect(readQueue(ws.ctx)).toEqual([]);
  });
});

type OutsideAction = 'write' | 'rename' | 'delete';

function outsideChange(action: OutsideAction, target: string, outside: string): void {
  if (action === 'write') {
    writeFileSync(target, outside);
    return;
  }
  if (action === 'rename') {
    const probe = join(dirname(target), '.outside-probe.tmp');
    writeFileSync(probe, outside);
    renameSync(probe, target);
    return;
  }
  unlinkSync(target);
}

describe('the documented residual of a save', () => {
  let ws: TestWorkspace;

  beforeEach(() => {
    control.before = null;
    control.scheduler = null;
    ws = makeWorkspace();
  });

  afterEach(() => {
    control.before = null;
    control.scheduler = null;
    ws.cleanup();
  });

  const realTarget = () => join(realpathSync.native(ws.root), 'spec', CHAPTER);

  for (const action of ['rename', 'delete'] as const) {
    it(`loses only the ${action} still in flight between the last look and the rename`, async () => {
      const outside = `${INTRO}A program changed the chapter.\n`;
      const mine = `${INTRO}The author's save.\n`;
      let fired = false;
      control.before = (name, args) => {
        if (name !== 'rename' || fired) return;
        fired = true;
        outsideChange(action, args[1] as string, outside);
      };

      const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

      expect(written.content).toBe(mine);
      expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
      expect(readQueue(ws.ctx)).toEqual([]);
    });
  }

  it('loses only the second write in flight when a program replaces the chapter and another writes to that file before the rename', async () => {
    const replaced = `${INTRO}The first program's text.\n`;
    const second = `${INTRO}The second program's text.\n`;
    const mine = `${INTRO}The author's save.\n`;
    let linked: string | null = null;
    let replacedFirst = false;
    let fired = false;
    control.before = (name, args) => {
      if (name === 'link') {
        linked = args[0] as string;
        return;
      }
      if (linked === null) return;
      if (name === 'stat' && !replacedFirst && args[0] === linked) {
        replacedFirst = true;
        const probe = join(dirname(linked), '.outside-first.tmp');
        writeFileSync(probe, replaced);
        renameSync(probe, linked);
        return;
      }
      if (name === 'rename' && replacedFirst && !fired) {
        fired = true;
        writeFileSync(linked, second);
      }
    };

    const written = await writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO));

    expect(written.content).toBe(mine);
    expect(readFileSync(realTarget(), 'utf8')).toBe(mine);
    expect(readQueue(ws.ctx)).toEqual([expect.objectContaining({ base: INTRO, proposed: replaced, who: WHILE_SAVING })]);
    expect(readQueue(ws.ctx).some((entry) => entry.proposed === second)).toBe(false);
  });
});

describe('under any interleaving of a save and a program’s change', () => {
  let injections = 0;
  let windowHits = 0;

  it('keeps the program’s change on disk or in the queue, except where the residual says it is lost', async () => {
    injections = 0;
    windowHits = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.nat({ max: 20 }),
        fc.constantFrom<OutsideAction>('write', 'rename', 'delete'),
        fc.string({ maxLength: 24 }),
        async (scheduler, injectAt, action, note) => {
          const ws = makeWorkspace();
          const text = note.replace(/[\r\n]/g, ' ');
          const outside = `${INTRO}Outside ${text}\n`;
          const mine = `${INTRO}Author ${text}\n`;
          const target = join(realpathSync.native(ws.root), 'spec', CHAPTER);
          let calls = 0;
          let injected = false;
          let injectedAt: string | null = null;
          try {
            control.scheduler = scheduler as unknown as SchedulerLike;
            control.before = (name) => {
              const at = calls++;
              if (at !== injectAt || injected) return;
              injected = true;
              injectedAt = name;
              control.scheduler?.scheduleFunction(() => outsideChange(action, target, outside))();
            };
            const outcome = await scheduler.waitFor(writeSpecFile(ws.ctx, CHAPTER, mine, hashText(INTRO))).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error })
            );
            await scheduler.waitIdle();
            control.before = null;
            control.scheduler = null;

            const queued = readQueue(ws.ctx);
            const diskText = existsSync(target) ? readFileSync(target, 'utf8') : null;
            if (!injected) {
              expect(outcome.ok && outcome.value.content).toBe(mine);
              expect(diskText).toBe(mine);
              expect(queued).toEqual([]);
              return true;
            }
            injections += 1;
            const queuedRemoval = queued.some((entry) => entry.proposed === null);
            if (queued.some((entry) => entry.proposed === outside)) windowHits += 1;
            const gap = injectedAt === 'rename';
            if (action === 'delete') {
              if (gap) {
                expect(outcome.ok).toBe(true);
                expect(diskText).toBe(mine);
                expect(queuedRemoval).toBe(false);
              } else {
                expect(diskText === null || queuedRemoval, `disk: ${JSON.stringify(diskText)}`).toBe(true);
                if (diskText !== null) expect(diskText).toBe(mine);
              }
            } else if (gap) {
              expect(outcome.ok).toBe(true);
              expect(diskText).toBe(mine);
              if (action === 'write') expect(queued.some((entry) => entry.proposed === outside)).toBe(true);
              else expect(queued.some((entry) => entry.proposed === outside)).toBe(false);
            } else {
              const kept = diskText === outside || queued.some((entry) => entry.proposed === outside);
              expect(kept, `disk: ${JSON.stringify(diskText)}`).toBe(true);
              if (!outcome.ok) {
                expect((outcome.error as { status?: number }).status).toBe(409);
                expect(diskText).toBe(outside);
              } else if (diskText === mine) {
                expect(queued.some((entry) => entry.proposed === outside)).toBe(true);
              }
            }
            for (const entry of queued) {
              expect(entry.base).not.toBe(entry.proposed);
              expect(entry.who).toBe(WHILE_SAVING);
            }
            return true;
          } finally {
            control.before = null;
            control.scheduler = null;
            ws.cleanup();
          }
        }
      ),
      { numRuns: 40 }
    );
    expect(injections).toBeGreaterThan(0);
    expect(windowHits).toBeGreaterThan(0);
  }, 180_000);
});
