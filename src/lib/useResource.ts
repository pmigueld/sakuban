import { useEffect, useRef } from 'react';
import { useMachine } from '@xstate/react';
import { resourceMachine } from './resourceMachine';

export type Resource<T> =
  | { status: 'loading'; data: undefined; error: null }
  | { status: 'ready' | 'refreshing'; data: T; error: null }
  | { status: 'failed'; data: T | undefined; error: string };

/**
 * Reads something for a component. `key` names what is read: when it changes, what was shown is dropped.
 * `revision` is anything that changes when the same thing should be read again: what is shown stays until the new answer is in.
 */
export function useResource<T>(key: string, load: () => Promise<T>, revision?: unknown): Resource<T> {
  // The machine holds one stable thunk, so whoever reads always calls the newest closure.
  const latest = useRef(load);
  const previous = useRef({ key, revision });
  const [snapshot, send] = useMachine(resourceMachine, { input: { key, load: () => latest.current() } });

  useEffect(() => {
    latest.current = load;
    const changedKey = previous.current.key !== key;
    const changedRevision = !Object.is(previous.current.revision, revision);
    previous.current = { key, revision };
    // The machine already starts by reading, so a fresh mount sends nothing.
    if (changedKey) send({ type: 'RESET', key });
    else if (changedRevision) send({ type: 'REFRESH' });
  });

  // On the render where `key` has just changed the effect above has not run yet: the snapshot still
  // holds the previous resource, and it must not be shown under the new name, not even for one frame.
  if (snapshot.context.key !== key) return { status: 'loading', data: undefined, error: null };

  switch (snapshot.value) {
    case 'ready':
      return { status: 'ready', data: snapshot.context.data as T, error: null };
    case 'refreshing':
      return { status: 'refreshing', data: snapshot.context.data as T, error: null };
    case 'failed':
      return {
        status: 'failed',
        data: snapshot.context.loaded ? (snapshot.context.data as T) : undefined,
        error: snapshot.context.error ?? 'The request failed',
      };
    default:
      return { status: 'loading', data: undefined, error: null };
  }
}
