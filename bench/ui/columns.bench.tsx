import {
  act,
  fireEvent,
  WorkbenchShell,
  aimAt,
  deliverWorkspace,
  loadingStore,
  measure,
  mountPointsTo,
  profiled,
  recordSample,
  stallServer,
  unmountAll,
} from './harness';
import { test } from 'bun:test';
import { QuickSwitcher } from '../../src/features/shell/QuickSwitcher';
import { select, setSwitcherOpen } from '../../src/store/actions';
import { getState, setState } from '../../src/store/store';
import { SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };
const rounds = (iterations: number) => ({ iterations, warmupIterations: 1, time: 0, warmupTime: 0 });

const FIND_INPUT = 'Find a chapter, a section, or some text';

const SIZED = { columnHeight: 600, columnWidth: 320, canvasWidth: 1280 };

function box(element: HTMLElement): void {
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 100, right: 300, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}

function cardHeight(ref: string | undefined): number {
  if (!ref) return 60;
  let sum = 0;
  for (const letter of ref) sum += letter.charCodeAt(0);
  return 80 + (sum % 3) * 20;
}

function contentHeight(element: Element | null): number {
  if (!element) return 0;
  if (element.classList.contains('ggroup-label')) return 20;
  if (element.classList.contains('gpreamble')) return 60;
  if (element.classList.contains('gslot')) return 44;
  if (element.classList.contains('gadd-first')) return 22;
  if (element.classList.contains('gcard')) return cardHeight((element as HTMLElement).dataset.ref);
  return 0;
}

function sizedViewport(): () => void {
  const saved: Array<{ target: object; key: string; descriptor?: PropertyDescriptor }> = [];
  const scrolls = new WeakMap<Element, number>();
  const sides = new WeakMap<Element, number>();
  const override = (target: object, key: string, descriptor: PropertyDescriptor) => {
    saved.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) });
    Object.defineProperty(target, key, { configurable: true, ...descriptor });
  };
  const rectOf = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  override(window, 'innerHeight', { value: 800, writable: true });
  override(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      if (this.classList.contains('gcol')) return SIZED.columnHeight;
      if (this.classList.contains('grow')) return (parseFloat(this.style.paddingTop) || 0) + contentHeight(this.firstElementChild);
      return contentHeight(this);
    },
  });
  override(Element.prototype, 'clientHeight', {
    get(this: Element) {
      return this.classList.contains('gcol') ? SIZED.columnHeight : 0;
    },
  });
  override(Element.prototype, 'clientWidth', {
    get(this: Element) {
      if (this.classList.contains('gcanvas')) return SIZED.canvasWidth;
      return this.classList.contains('gcol') ? SIZED.columnWidth : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetWidth', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? SIZED.columnWidth : 0;
    },
  });
  override(HTMLElement.prototype, 'offsetLeft', {
    get(this: HTMLElement) {
      return this.classList.contains('gcol') ? Number(this.dataset.depth ?? 0) * SIZED.columnWidth : 0;
    },
  });
  override(Element.prototype, 'scrollTop', {
    get(this: Element) {
      return scrolls.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrolls.set(this, Math.max(0, value));
    },
  });
  override(Element.prototype, 'scrollLeft', {
    get(this: Element) {
      return sides.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      sides.set(this, Math.max(0, value));
    },
  });
  override(Element.prototype, 'scrollTo', {
    value(this: Element, options: ScrollToOptions) {
      if (options && typeof options === 'object') {
        if (typeof options.top === 'number') this.scrollTop = options.top;
        if (typeof options.left === 'number') this.scrollLeft = options.left;
      }
    },
  });
  override(Element.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      if (this.classList.contains('gcol')) {
        return rectOf(Number((this as HTMLElement).dataset.depth ?? 0) * SIZED.columnWidth, 0, SIZED.columnWidth, SIZED.columnHeight);
      }
      if (this.classList.contains('gcanvas')) return rectOf(0, 0, SIZED.canvasWidth, SIZED.columnHeight);
      const row = this.closest?.('.grow');
      if (row instanceof HTMLElement) {
        const col = row.closest('.gcol');
        return rectOf(0, (parseFloat(row.style.top) || 0) + (parseFloat(row.style.paddingTop) || 0) - (col?.scrollTop ?? 0), SIZED.columnWidth, contentHeight(this));
      }
      return rectOf(0, 0, 0, 0);
    },
  });
  return () => {
    for (const item of saved.reverse()) {
      if (item.descriptor) Object.defineProperty(item.target, item.key, item.descriptor);
      else delete (item.target as Record<string, unknown>)[item.key];
    }
  };
}

function mountedCards(): number {
  return document.querySelectorAll('.gcard[data-ref]').length;
}

for (const size of SIZES) {
  const files = specFiles(size);

  test(`Columns at ${size.words}`, async ({ bench }) => {
    await bench(
      `opening a workspace into Columns at ${size.words}`,
      () => {
        unmountAll();
        loadingStore({ layout: 'columns' });
        profiled(
          <>
            <WorkbenchShell />
            <QuickSwitcher />
          </>
        );
        recordSample(`open columns ${size.label}`, measure(() => deliverWorkspace(files)));
      }
    ).run(ONCE);

    const refs = getState().spec.sections.map((section) => section.ref);
    const near = refs.slice(0, Math.min(refs.length, 100));
    let step = 0;
    await bench(
      `moving the selection to the next card at ${size.words}`,
      () => {
        const ref = near[step++ % near.length];
        recordSample(`select card ${size.label}`, measure(() => select(ref)));
      }
    ).run(rounds(size.label === '100x100' ? 3 : 6));

    await bench(
      `one store notification with the canvas open at ${size.words}`,
      () => {
        recordSample(`notify ${size.label}`, measure(() => setState({})));
      }
    ).run(rounds(size.label === '100x100' ? 4 : 8));

    const head = document.querySelector<HTMLElement>(`.gcard[data-ref="${near[0]}"] .gcard-head`);
    if (!head) throw new Error('no card head to drag');
    box(head);
    const rAF = window.requestAnimationFrame;
    window.requestAnimationFrame = () => 0;
    act(() => {
      fireEvent.pointerDown(head, { clientX: 40, clientY: 40, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' });
    });
    let move = 0;
    await bench(
      `one step of dragging a card across columns at ${size.words}`,
      () => {
        const over = near[1 + (move++ % 5)];
        const card = mountPointsTo(over);
        box(card);
        aimAt(card);
        recordSample(
          `drag move ${size.label}`,
          measure(() => {
            fireEvent.pointerMove(window, { clientX: 120 + move, clientY: move % 2 === 0 ? 20 : 80, buttons: 1, pointerId: 1, pointerType: 'mouse' });
          }, { count: false })
        );
      }
    ).run(rounds(size.label === '100x100' ? 3 : 6));
    act(() => {
      fireEvent.pointerCancel(window, { pointerId: 1 });
    });
    window.requestAnimationFrame = rAF;
    aimAt(null);

    await bench(
      `opening Find at ${size.words}`,
      () => {
        recordSample(`find open ${size.label}`, measure(() => setSwitcherOpen(true)));
      }
    ).run(ONCE);
    let typed = 0;
    const queries = ['w', 'wo', 'wor', 'work', 'works', 'worksp', 'workspa', 'workspac'];
    await bench(
      `typing a letter into Find at ${size.words}`,
      () => {
        const input = document.querySelector<HTMLInputElement>(`input[placeholder="${FIND_INPUT}"]`) ?? document.querySelector<HTMLInputElement>(`[aria-label="${FIND_INPUT}"]`);
        if (!input) throw new Error('the Find field is not open');
        const value = queries[typed++ % queries.length];
        recordSample(`find type ${size.label}`, measure(() => fireEvent.change(input, { target: { value } })));
      }
    ).run(rounds(size.label === '100x100' ? 3 : 6));
    act(() => setSwitcherOpen(false));
  }, 3_600_000);

  test(`Columns at ${size.words} in a sized viewport`, async ({ bench }) => {
    const restore = sizedViewport();
    try {
      unmountAll();
      loadingStore({ layout: 'columns' });
      profiled(
        <>
          <WorkbenchShell />
          <QuickSwitcher />
        </>
      );
      await bench(
        `opening a sized Columns at ${size.words}`,
        () => {
          const timing = measure(() => deliverWorkspace(files));
          recordSample(`sized open columns ${size.label} (${mountedCards()} cards, ${timing.components} components)`, timing);
        }
      ).run(ONCE);

      const refs = getState().spec.sections.map((section) => section.ref);
      const far = refs[Math.floor(refs.length * 0.75)];
      await bench(
        `selecting a far card at ${size.words} in a sized viewport`,
        () => {
          const timing = measure(() => {
            select(far);
            for (const column of document.querySelectorAll<HTMLElement>('.gcol')) fireEvent.scroll(column);
          }, { count: false });
          recordSample(`sized select ${size.label} (${mountedCards()} cards)`, timing);
        }
      ).run(ONCE);

      const column = document.querySelector<HTMLElement>('.gcol[data-depth="1"]');
      if (!column) throw new Error('no second column');
      await bench(
        `scrolling a column at ${size.words} in a sized viewport`,
        () => {
          const timing = measure(() => {
            column.scrollTop += 600;
            fireEvent.scroll(column);
          }, { count: false });
          recordSample(`sized scroll ${size.label} (${mountedCards()} cards)`, timing);
        }
      ).run(rounds(3));
    } finally {
      unmountAll();
      restore();
    }
  }, 3_600_000);
}
