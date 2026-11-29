import { deliverWorkspace, fireEvent, loadingStore, measure, profiled, recordSample, stallServer, unmountAll } from './harness';
import { test } from 'bun:test';
import { Contents } from '../../src/features/contents/Contents';
import { useApp } from '../../src/store/store';
import { SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };
const VIEWPORT = 700;

function measuredColumn(): () => void {
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const index = this.dataset?.contentsRow;
      return index === undefined ? offsetHeight.get!.call(this) : 26 + (Number(index) % 9) * 3;
    },
  });
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('contents-scroll') ? VIEWPORT : clientHeight.get!.call(this);
    },
  });
  return () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
    Object.defineProperty(Element.prototype, 'clientHeight', clientHeight);
  };
}

function ContentsPage() {
  const phase = useApp((s) => s.phase);
  return phase === 'ready' ? <Contents readOnly={false} /> : <p>Opening the workspace…</p>;
}

for (const size of SIZES) {
  const files = specFiles(size);

  test(`Contents at ${size.words}`, async ({ bench }) => {
    const restore = measuredColumn();
    try {
      await bench(
        `opening the contents with a ${VIEWPORT}px viewport at ${size.words}`,
        () => {
          unmountAll();
          loadingStore({ layout: 'page', contentsOpen: true, marginOpen: false });
          profiled(<ContentsPage />);
          recordSample(`open contents sized ${size.label}`, measure(() => deliverWorkspace(files)));
        }
      ).run(ONCE);

      await bench(
        `scrolling the ${VIEWPORT}px contents viewport at ${size.words}`,
        () => {
          const box = document.querySelector<HTMLElement>('.contents-scroll');
          recordSample(
            `scroll contents sized ${size.label}`,
            measure(() => {
              if (!box) return;
              box.scrollTop = 3000;
              fireEvent.scroll(box);
            })
          );
        }
      ).run(ONCE);
    } finally {
      restore();
    }
  }, 3_600_000);
}
