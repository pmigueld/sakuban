// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { serial } from '../serial.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every queued microtask and timer callback run, so nothing that could start early stays hidden. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('serial', () => {
  it('runs tasks under one key one at a time, in the order they were queued', async () => {
    const log: string[] = [];
    const gate = deferred();
    const first = serial('key', async () => {
      log.push('first start');
      await gate.promise;
      log.push('first end');
      return 1;
    });
    const second = serial('key', async () => {
      log.push('second start');
      await Promise.resolve();
      log.push('second end');
      return 2;
    });
    const third = serial('key', async () => {
      log.push('third start');
      return 3;
    });

    await settle();
    expect(log).toEqual(['first start']);

    gate.resolve();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(log).toEqual(['first start', 'first end', 'second start', 'second end', 'third start']);
  });

  it('lets tasks under different keys run at the same time', async () => {
    const log: string[] = [];
    const gate = deferred();
    const left = serial('left', async () => {
      log.push('left start');
      await gate.promise;
      log.push('left end');
    });
    const right = serial('right', async () => {
      log.push('right start');
      await gate.promise;
      log.push('right end');
    });

    await settle();
    expect(log.sort()).toEqual(['left start', 'right start']);

    gate.resolve();
    await Promise.all([left, right]);
    expect(log.sort()).toEqual(['left end', 'left start', 'right end', 'right start']);
  });

  it('rejects only the task that failed, and still runs the ones queued after it', async () => {
    const failure = new Error('this one failed');
    const log: string[] = [];
    const failed = serial('key', async () => {
      log.push('failing start');
      throw failure;
    });
    const after = serial('key', async () => {
      log.push('after start');
      return 'after';
    });

    await expect(failed).rejects.toBe(failure);
    expect(await after).toBe('after');
    expect(log).toEqual(['failing start', 'after start']);
  });

  it('forgets a key once its queue is empty, so the next task starts at once', async () => {
    const gate = deferred();
    const held = serial('key', async () => {
      await gate.promise;
      return 'held';
    });
    gate.resolve();
    expect(await held).toBe('held');

    // Nothing is left waiting behind: a task queued now runs without waiting for anything.
    const raced = await Promise.race([
      serial('key', async () => 'ran at once'),
      new Promise((resolve) => setTimeout(() => resolve('waited'), 1000)),
    ]);
    expect(raced).toBe('ran at once');
  });
});
