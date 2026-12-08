import { spyOn, type Mock } from 'bun:test';

export type Mocked<T> = T extends (...args: never[]) => unknown ? Mock<T> & T : { [K in keyof T]: Mocked<T[K]> };

export function mocked<T>(value: T): Mocked<T> {
  return value as Mocked<T>;
}

const stubbed = new Map<string, { global: PropertyDescriptor | undefined; window: PropertyDescriptor | undefined }>();

function windowOtherThanGlobal(): Record<string, unknown> | undefined {
  const candidate = (globalThis as unknown as { window?: Record<string, unknown> }).window;
  return candidate !== undefined && candidate !== (globalThis as unknown) ? candidate : undefined;
}

export function stubGlobal(name: string, value: unknown): void {
  const window = windowOtherThanGlobal();
  if (!stubbed.has(name)) {
    stubbed.set(name, {
      global: Object.getOwnPropertyDescriptor(globalThis, name),
      window: window ? Object.getOwnPropertyDescriptor(window, name) : undefined,
    });
  }
  const descriptor = { value, writable: true, configurable: true, enumerable: true };
  Object.defineProperty(globalThis, name, descriptor);
  if (window) Object.defineProperty(window, name, descriptor);
}

function restore(target: object, name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(target, name, descriptor);
  else delete (target as Record<string, unknown>)[name];
}

export function unstubAllGlobals(): void {
  const window = windowOtherThanGlobal();
  for (const [name, original] of stubbed) {
    restore(globalThis, name, original.global);
    if (window) restore(window, name, original.window);
  }
  stubbed.clear();
}

type StorageMethod = 'getItem' | 'setItem' | 'removeItem' | 'clear' | 'key';
type StorageEntry = { original: (...args: unknown[]) => unknown; holder: Partial<Record<StorageMethod, (...args: unknown[]) => unknown>>; method: StorageMethod };
const storageSpies = new Map<Storage, Map<StorageMethod, StorageEntry>>();

export function spyOnStorage<M extends StorageMethod>(storage: Storage, method: M): Mock<Storage[M]> {
  let methods = storageSpies.get(storage);
  if (!methods) {
    methods = new Map();
    storageSpies.set(storage, methods);
  }
  let entry = methods.get(method);
  if (!entry) {
    const original = storage[method] as (...args: unknown[]) => unknown;
    const holder: StorageEntry['holder'] = { [method]: original };
    entry = { original, holder, method };
    methods.set(method, entry);
    Object.defineProperty(storage, method, { configurable: true, enumerable: true, get: () => holder[method] });
  }
  const { original, holder } = entry;
  holder[method] = original;
  const spy = spyOn(holder as Record<M, (...args: unknown[]) => unknown>, method);
  spy.mockImplementation(function (...args: unknown[]) {
    return original.apply(storage, args);
  });
  return spy as unknown as Mock<Storage[M]>;
}

export function restoreStorageSpies(): void {
  for (const [storage, methods] of storageSpies) {
    for (const { original, holder, method } of methods.values()) {
      holder[method] = original;
      Object.defineProperty(storage, method, { value: original, writable: true, configurable: true, enumerable: true });
    }
  }
  storageSpies.clear();
}
