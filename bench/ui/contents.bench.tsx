import { bench, group } from 'mitata';
import { act, deliverWorkspace, fireEvent, loadingStore, measure, memo, overrideProperty, profiled, recordSample, sampled, stallServer, unmountAll } from './harness';
import { Contents } from '../../src/features/contents/Contents';
import { useApp } from '../../src/store/store';
import { SIZES, specFiles } from './fixtures';

const VIEWPORT = 700;

export function measuredColumn(): () => void {
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!;
  const restoreOffset = overrideProperty(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      const index = this.dataset?.contentsRow;
      return index === undefined ? offsetHeight.get!.call(this) : 26 + (Number(index) % 9) * 3;
    },
  });
  const restoreClient = overrideProperty(HTMLElement.prototype, 'clientHeight', {
    get(this: Element) {
      return this.classList.contains('contents-scroll') ? VIEWPORT : clientHeight.get!.call(this);
    },
  });
  return () => {
    restoreClient();
    restoreOffset();
  };
}

function ContentsPage() {
  const phase = useApp((s) => s.phase);
  return phase === 'ready' ? <Contents readOnly={false} /> : <p>Opening the workspace…</p>;
}

export function registerContentsBenchmarks(): void {
  stallServer();

  let restore: (() => void) | undefined;
  const enable = () => {
    restore ??= measuredColumn();
  };
  const disable = () => {
    restore?.();
    restore = undefined;
  };
  const openContents = (files: ReturnType<typeof specFiles>) => {
    unmountAll();
    loadingStore({ layout: 'page', contentsOpen: true, marginOpen: false });
    profiled(<ContentsPage />);
    act(() => deliverWorkspace(files));
  };

  for (const size of SIZES) {
    const files = memo(() => specFiles(size));

    group(`Contents at ${size.words}`, () => {
      bench(`opening the contents with a ${VIEWPORT}px viewport at ${size.words}`, function* () {
        enable();
        try {
          yield sampled(() => {
            unmountAll();
            loadingStore({ layout: 'page', contentsOpen: true, marginOpen: false });
            profiled(<ContentsPage />);
            const timing = measure(() => deliverWorkspace(files()));
            recordSample(`open contents sized ${size.label}`, timing);
            return timing;
          });
        } finally {
          disable();
        }
      });

      bench(`scrolling the ${VIEWPORT}px contents viewport at ${size.words}`, function* () {
        enable();
        openContents(files());
        try {
          yield sampled(() => {
            const box = document.querySelector<HTMLElement>('.contents-scroll');
            const timing = measure(() => {
              if (!box) return;
              box.scrollTop = 3000;
              fireEvent.scroll(box);
            });
            recordSample(`scroll contents sized ${size.label}`, timing);
            return timing;
          });
        } finally {
          unmountAll();
          disable();
        }
      });
    });
  }
}
