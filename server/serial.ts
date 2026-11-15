/**
 * Work that must not overlap, queued by key: git writes to one repository, changes to one
 * specification folder. A queue rather than a state machine, because all there is to know about it
 * is who is next.
 */
const queues = new Map<string, Promise<unknown>>();

/** Runs `task` after every task queued earlier under the same key has finished, whether it succeeded or failed. */
export function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}
