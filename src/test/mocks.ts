import { mock, type Mock } from 'bun:test';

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
const storageSpies = new Map<Storage, Map<StorageMethod, PropertyDescriptor>>();

export function spyOnStorage<M extends StorageMethod>(storage: Storage, method: M): Mock<Storage[M]> {
  let originals = storageSpies.get(storage);
  if (!originals) {
    originals = new Map();
    storageSpies.set(storage, originals);
  }
  if (!originals.has(method)) {
    const value = storage[method];
    originals.set(method, { value, writable: true, configurable: true, enumerable: true });
  }
  const original = originals.get(method)!.value as (...args: unknown[]) => unknown;
  const spy = mock((...args: unknown[]) => original(...args)) as unknown as Mock<Storage[M]>;
  Object.defineProperty(storage, method, { value: spy, writable: true, configurable: true, enumerable: true });
  return spy;
}

export function restoreStorageSpies(): void {
  for (const [storage, originals] of storageSpies) {
    for (const [method, descriptor] of originals) Object.defineProperty(storage, method, descriptor);
  }
  storageSpies.clear();
}
