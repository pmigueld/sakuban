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
import { test } from 'vitest';
import { QuickSwitcher } from '../../src/features/shell/QuickSwitcher';
import { select, setSwitcherOpen } from '../../src/store/actions';
import { getState, setState } from '../../src/store/store';
import { SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };
const rounds = (iterations: number) => ({ iterations, warmupIterations: 1, time: 0, warmupTime: 0 });

const FIND_INPUT = 'Find a chapter, a section, or some text';

function box(element: HTMLElement): void {
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 100, right: 300, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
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
}
