import { bench, group } from 'mitata';
import {
  act,
  fireEvent,
  screen,
  WorkbenchShell,
  deliverWorkspace,
  loadingStore,
  measure,
  memo,
  overrideProperty,
  profiled,
  recordSample,
  sampled,
  stallServer,
  textArea,
  unmountAll,
} from './harness';
import { RunDetail } from '../../src/features/margin/RunDetail';
import { select, setView, startEditing } from '../../src/store/actions';
import { getState, setFiles, setState } from '../../src/store/store';
import { editedFiles, eventsFixture, runsFixture, SIZES, specFiles } from './fixtures';

const VIEWPORT = 700;

function measuredViewport(): () => void {
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!;
  const restoreOffset = overrideProperty(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      const index = this.dataset?.docRow;
      return index === undefined ? offsetHeight.get!.call(this) : 96 + (Number(index) % 9) * 36;
    },
  });
  const restoreClient = overrideProperty(HTMLElement.prototype, 'clientHeight', {
    get(this: Element) {
      return this.classList.contains('doc-scroll') ? VIEWPORT : clientHeight.get!.call(this);
    },
  });
  return () => {
    restoreClient();
    restoreOffset();
  };
}

type SpecFiles = ReturnType<typeof specFiles>;

function openDocument(files: SpecFiles): void {
  unmountAll();
  loadingStore({ layout: 'page' });
  profiled(<WorkbenchShell />);
  act(() => deliverWorkspace(files));
}

function firstSection(): string {
  return getState().spec.sections[0].ref;
}

export function registerDocumentBenchmarks(): void {
  stallServer();

  let restoreViewport: (() => void) | undefined;
  const enable = () => {
    restoreViewport ??= measuredViewport();
  };
  const disable = () => {
    restoreViewport?.();
    restoreViewport = undefined;
  };

  for (const size of SIZES) {
    const files = memo(() => specFiles(size));

    group(`Document with a measured viewport at ${size.words}`, () => {
      bench(`opening a workspace into the document with a ${VIEWPORT}px viewport at ${size.words}`, function* () {
        enable();
        try {
          yield sampled(() => {
            unmountAll();
            loadingStore({ layout: 'page' });
            profiled(<WorkbenchShell />);
            const timing = measure(() => deliverWorkspace(files()));
            recordSample(`open document sized ${size.label}`, timing);
            return timing;
          });
        } finally {
          disable();
        }
      });

      bench(`scrolling the ${VIEWPORT}px viewport to the middle of the document at ${size.words}`, function* () {
        enable();
        openDocument(files());
        try {
          yield sampled(() => {
            const box = document.querySelector<HTMLElement>('.doc-scroll');
            const timing = measure(() => {
              if (!box) return;
              box.scrollTop = 30_000;
              fireEvent.scroll(box);
            });
            recordSample(`scroll document sized ${size.label}`, timing);
            return timing;
          });
        } finally {
          unmountAll();
          disable();
        }
      });
    });

    group(`Document at ${size.words}`, () => {
      bench(`opening a workspace into the document at ${size.words}`, function* () {
        yield sampled(() => {
          unmountAll();
          loadingStore({ layout: 'page' });
          profiled(<WorkbenchShell />);
          const timing = measure(() => deliverWorkspace(files()));
          recordSample(`open document ${size.label}`, timing);
          return timing;
        });
      });

      bench(`saving an edit to the selected section at ${size.words}`, function* () {
        openDocument(files());
        act(() => select(firstSection()));
        let revision = 0;
        yield sampled(() => {
          revision++;
          const timing = measure(() => setFiles(editedFiles(files(), 0, revision)));
          recordSample(`save edit ${size.label}`, timing);
          return timing;
        });
      });

      bench(`typing a character into the selected section's editor at ${size.words}`, function* () {
        openDocument(files());
        const target = firstSection();
        act(() => select(target));
        act(() => startEditing(target));
        const base = getState().editSession?.actor.getSnapshot().context.body ?? '';
        let typed = 0;
        try {
          yield sampled(() => {
            typed++;
            const timing = measure(() => fireEvent.change(textArea('Text'), { target: { value: `${base}${'x'.repeat((typed % 5) + 1)}` } }));
            recordSample(`type char ${size.label}`, timing);
            return timing;
          });
        } finally {
          act(() => {
            getState().editSession?.actor.send({ type: 'ESCAPE' });
            getState().editSession?.actor.send({ type: 'DISCARD' });
          });
        }
      });

      const showRunDetail = (files: SpecFiles, seeded: number) => {
        openDocument(files);
        const target = firstSection();
        act(() => select(target));
        const run = runsFixture(1, [target])[0];
        act(() => setState({ runs: [run], openRunId: run.id }));
        profiled(<RunDetail run={run} readOnly={false} />);
        act(() => fireEvent.click(screen.getByRole('tab', { name: 'Log' })));
        act(() => setState({ liveEvents: { [run.id]: eventsFixture(seeded) } }));
        return run.id;
      };

      for (const seeded of [200, 800]) {
        bench(`a run event arriving while ${seeded} lines are shown at ${size.words}`, function* () {
          const runId = showRunDetail(files(), seeded);
          let seq = seeded;
          yield sampled(() => {
            act(() => setState({ liveEvents: { [runId]: eventsFixture(seeded) } }));
            seq = seeded;
            const event = eventsFixture(1, seq++)[0];
            const timing = measure(() => setState((s) => ({ liveEvents: { ...s.liveEvents, [runId]: [...(s.liveEvents[runId] ?? []), event] } })), { count: false });
            recordSample(`stream event ${seeded} ${size.label}`, timing);
            return timing;
          });
        });
      }

      bench(`switching from the document to a comparison at ${size.words}`, function* () {
        openDocument(files());
        const target = firstSection();
        const compared = runsFixture(2, [target]).map((candidate, index) => ({ ...candidate, id: `compared-${index}` }));
        act(() => setState((s) => ({ runs: [...compared, ...s.runs], compareIds: compared.map((candidate) => candidate.id) })));
        yield sampled(() => {
          act(() => setView('document'));
          const timing = measure(() => setView('compare'));
          recordSample(`switch to compare ${size.label}`, timing);
          return timing;
        });
      });

      bench(`switching from a comparison back to the document at ${size.words}`, function* () {
        openDocument(files());
        const target = firstSection();
        const compared = runsFixture(2, [target]).map((candidate, index) => ({ ...candidate, id: `compared-${index}` }));
        act(() => setState((s) => ({ runs: [...compared, ...s.runs], compareIds: compared.map((candidate) => candidate.id) })));
        yield sampled(() => {
          act(() => setView('compare'));
          const timing = measure(() => setView('document'));
          recordSample(`switch to document ${size.label}`, timing);
          return timing;
        });
      });
    });
  }
}
