import { useEffect, useRef } from 'react';
import { useMachine } from '@xstate/react';
import { resourceMachine } from './resourceMachine';

export type Resource<T> =
  | { status: 'loading'; data: undefined; error: null }
  | { status: 'ready' | 'refreshing'; data: T; error: null }
  | { status: 'failed'; data: T | undefined; error: string };

export function useResource<T>(key: string, load: () => Promise<T>, revision?: unknown): Resource<T> {
  const latest = useRef(load);
  const previous = useRef({ key, revision });
  const [snapshot, send] = useMachine(resourceMachine, { input: { key, load: () => latest.current() } });

  useEffect(() => {
    latest.current = load;
    const changedKey = previous.current.key !== key;
    const changedRevision = !Object.is(previous.current.revision, revision);
    previous.current = { key, revision };
    if (changedKey) send({ type: 'RESET', key });
    else if (changedRevision) send({ type: 'REFRESH' });
  });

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
