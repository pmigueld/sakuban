import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { createActor } from 'xstate';
import { resourceMachine } from '../../lib/resourceMachine';
import { Resource, useResource } from '../../lib/useResource';
import { api } from '../../api/client';
import { RunFileDiff } from '../../features/runs/RunFileDiff';

/** A promise the test resolves or rejects by hand, so a read can be kept open or made to answer late. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets the actor process an answer it has been waiting for. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Feeds the reads one at a time, so a test can decide when each one answers. */
function reads<T>() {
  const pending: Array<ReturnType<typeof deferred<T>>> = [];
  const load = () => {
    const next = deferred<T>();
    pending.push(next);
    return next.promise;
  };
  return { pending, load };
}

describe('resourceMachine', () => {
  it('drops the answer of a read that a reset replaced, even when it arrives later', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    expect(pending).toHaveLength(1);

    actor.send({ type: 'RESET', key: 'b' });
    expect(pending).toHaveLength(2);

    pending[1].resolve('second');
    await flush();
    expect(actor.getSnapshot().value).toBe('ready');
    expect(actor.getSnapshot().context.data).toBe('second');

    pending[0].resolve('first');
    await flush();
    expect(actor.getSnapshot().context.data).toBe('second');

    actor.stop();
  });

  it('starts a new read when a refresh arrives while the first one is still under way', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    expect(pending).toHaveLength(1);

    actor.send({ type: 'REFRESH' });
    expect(actor.getSnapshot().value).toBe('loading');
    expect(pending).toHaveLength(2);

    pending[1].resolve('started over');
    await flush();
    expect(actor.getSnapshot().context.data).toBe('started over');

    pending[0].resolve('stale');
    await flush();
    expect(actor.getSnapshot().context.data).toBe('started over');

    actor.stop();
  });

  it('drops the answer of a read that a refresh replaced', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].resolve('first');
    await flush();

    actor.send({ type: 'REFRESH' });
    expect(actor.getSnapshot().value).toBe('refreshing');
    expect(pending).toHaveLength(2);

    // A second refresh while the first is still under way: the first one now answers for nobody.
    actor.send({ type: 'REFRESH' });
    expect(actor.getSnapshot().value).toBe('refreshing');
    expect(pending).toHaveLength(3);

    pending[2].resolve('third');
    await flush();
    expect(actor.getSnapshot().value).toBe('ready');
    expect(actor.getSnapshot().context.data).toBe('third');

    pending[1].resolve('swallowed');
    await flush();
    expect(actor.getSnapshot().context.data).toBe('third');

    actor.stop();
  });

  it('clears the shown value and the error at once on a reset', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].reject(new Error('The run is gone'));
    await flush();
    expect(actor.getSnapshot().value).toBe('failed');
    expect(actor.getSnapshot().context.error).toBe('The run is gone');

    actor.send({ type: 'RESET', key: 'b' });
    expect(actor.getSnapshot().value).toBe('loading');
    expect(actor.getSnapshot().context).toMatchObject({ key: 'b', data: undefined, loaded: false, error: null });
    expect(pending).toHaveLength(2);

    actor.stop();
  });

  it('keeps the shown value while a refresh is under way', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].resolve('first');
    await flush();

    actor.send({ type: 'REFRESH' });
    expect(actor.getSnapshot().value).toBe('refreshing');
    expect(actor.getSnapshot().context.data).toBe('first');

    pending[1].resolve('second');
    await flush();
    expect(actor.getSnapshot().value).toBe('ready');
    expect(actor.getSnapshot().context.data).toBe('second');

    actor.stop();
  });

  it('ends in failed with the old value when a refresh fails', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].resolve('first');
    await flush();

    actor.send({ type: 'REFRESH' });
    pending[1].reject(new Error('The server went away'));
    await flush();

    expect(actor.getSnapshot().value).toBe('failed');
    expect(actor.getSnapshot().context.data).toBe('first');
    expect(actor.getSnapshot().context.error).toBe('The server went away');

    actor.stop();
  });

  it('reads again after a failure, and success clears the error', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].reject(new Error('First read failed'));
    await flush();
    expect(actor.getSnapshot().value).toBe('failed');

    actor.send({ type: 'REFRESH' });
    expect(actor.getSnapshot().value).toBe('loading');
    expect(pending).toHaveLength(2);
    pending[1].resolve('second time lucky');
    await flush();

    expect(actor.getSnapshot().value).toBe('ready');
    expect(actor.getSnapshot().context.error).toBeNull();
    expect(actor.getSnapshot().context.data).toBe('second time lucky');

    actor.stop();
  });

  it('reads again on a reset after a refresh failed', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].resolve('first');
    await flush();
    actor.send({ type: 'REFRESH' });
    pending[1].reject(new Error('Refresh failed'));
    await flush();
    expect(actor.getSnapshot().value).toBe('failed');

    actor.send({ type: 'RESET', key: 'b' });
    expect(actor.getSnapshot().value).toBe('loading');
    pending[2].resolve('other');
    await flush();

    expect(actor.getSnapshot().value).toBe('ready');
    expect(actor.getSnapshot().context).toMatchObject({ key: 'b', data: 'other', error: null });

    actor.stop();
  });

  it('uses the plain message when a failure carries none', async () => {
    const { pending, load } = reads<string>();
    const actor = createActor(resourceMachine, { input: { key: 'a', load } }).start();
    pending[0].reject('not an error');
    await flush();

    expect(actor.getSnapshot().context.error).toBe('The request failed');

    actor.stop();
  });
});

/** Reads a value the test controls, through the key and revision the way a component would. */
function useTestResource(props: { key: string; load: () => Promise<string>; revision?: unknown }) {
  return useResource(props.key, props.load, props.revision);
}

describe('useResource', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('loads and reports the value as ready', async () => {
    const { result } = renderHook(() => useResource('a', () => Promise.resolve('the value')));
    expect(result.current).toEqual({ status: 'loading', data: undefined, error: null });

    await waitFor(() => expect(result.current).toEqual({ status: 'ready', data: 'the value', error: null }));
  });

  it('shows nothing of the old resource on the render where the key changes', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const seen: Array<Resource<string>> = [];
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => {
        const resource = useTestResource({ key, load: () => (key === 'a' ? first.promise : second.promise) });
        seen.push(resource);
        return resource;
      },
      { initialProps: { key: 'a' } }
    );
    first.resolve('A');
    await waitFor(() => expect(result.current.data).toBe('A'));

    seen.length = 0;
    rerender({ key: 'b' });
    // The effect that tells the machine about the new key runs after the render, so this is the
    // value the new name would have been shown under: it must already be empty.
    expect(seen[0]).toEqual({ status: 'loading', data: undefined, error: null });
    expect(seen.every((resource) => resource.data !== 'A')).toBe(true);

    second.resolve('B');
    await waitFor(() => expect(result.current).toEqual({ status: 'ready', data: 'B', error: null }));
  });

  it('keeps the shown value while a changed revision is read again', async () => {
    const second = deferred<string>();
    let call = 0;
    const load = () => (call++ === 0 ? Promise.resolve('one') : second.promise);
    const { result, rerender } = renderHook(({ revision }: { revision: string }) => useTestResource({ key: 'a', load, revision }), {
      initialProps: { revision: 'r1' },
    });
    await waitFor(() => expect(result.current).toEqual({ status: 'ready', data: 'one', error: null }));

    rerender({ revision: 'r2' });
    await waitFor(() => expect(result.current.status).toBe('refreshing'));
    expect(result.current.data).toBe('one');

    second.resolve('two');
    await waitFor(() => expect(result.current).toEqual({ status: 'ready', data: 'two', error: null }));
  });

  it('shows no error from the previous resource after the key changes', async () => {
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useTestResource({ key, load: () => (key === 'a' ? Promise.reject(new Error('That run no longer exists')) : Promise.resolve('fine')) }),
      { initialProps: { key: 'a' } }
    );
    await waitFor(() => expect(result.current).toEqual({ status: 'failed', data: undefined, error: 'That run no longer exists' }));

    rerender({ key: 'b' });
    expect(result.current).toEqual({ status: 'loading', data: undefined, error: null });

    await waitFor(() => expect(result.current).toEqual({ status: 'ready', data: 'fine', error: null }));
  });
});

describe('RunFileDiff', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the second file its own diff instead of the first file’s error', async () => {
    vi.spyOn(api, 'runDiff').mockImplementation((_runId, options) =>
      options?.path === 'broken.ts'
        ? Promise.reject(new Error('That diff could not be read'))
        : Promise.resolve({
            diff: ['diff --git a/good.ts b/good.ts', '--- a/good.ts', '+++ b/good.ts', '@@ -1 +1 @@', '-old line', '+new line'].join('\n'),
            files: [],
          })
    );

    const { container, rerender } = render(<RunFileDiff runId="run-1" path="broken.ts" scope="code" />);
    await waitFor(() => expect(container.textContent).toContain('That diff could not be read'));

    rerender(<RunFileDiff runId="run-1" path="good.ts" scope="code" />);
    await waitFor(() => expect(container.textContent).toContain('+new line'));
    expect(container.textContent).not.toContain('That diff could not be read');
  });
});
