import type { Mock } from 'bun:test';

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
