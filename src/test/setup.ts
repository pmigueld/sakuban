import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { expect } from 'bun:test';

GlobalRegistrator.register({ url: 'http://localhost:3000/' });
const { default: _all, toBeInTheDOM: _deprecated, ...matchers } = await import('@testing-library/jest-dom/matchers');
expect.extend(matchers);

const { prettyDOM } = await import('@testing-library/dom');
Object.defineProperty(window.Node.prototype, Bun.inspect.custom, {
  configurable: true,
  value(this: Node) {
    if (this.nodeType === Node.ELEMENT_NODE || this.nodeType === Node.DOCUMENT_NODE) return prettyDOM(this as Element, 7000, { highlight: false }) || this.nodeName;
    return this.textContent ? `${this.nodeName} ${JSON.stringify(this.textContent.slice(0, 200))}` : this.nodeName;
  },
});

if (typeof Element !== 'undefined') {
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  const nextFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16) as unknown as number;
  const cancelFrame = (id: number) => clearTimeout(id);
  for (const scope of new Set<object>([window, globalThis])) {
    Object.assign(scope, { requestAnimationFrame: nextFrame, cancelAnimationFrame: cancelFrame });
  }
}

if (typeof performance !== 'undefined') {
  for (const method of ['mark', 'measure', 'clearMarks', 'clearMeasures'] as const) {
    if (typeof (performance as unknown as Record<string, unknown>)[method] !== 'function') {
      Object.defineProperty(performance, method, { writable: true, configurable: true, value: () => undefined });
    }
  }
  for (const method of ['getEntries', 'getEntriesByName', 'getEntriesByType'] as const) {
    if (typeof (performance as unknown as Record<string, unknown>)[method] !== 'function') {
      Object.defineProperty(performance, method, { writable: true, configurable: true, value: () => [] });
    }
  }
}

if (typeof window !== 'undefined') {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement('style'), { textContent: '[popover] { display: block !important }' })
  );
}
