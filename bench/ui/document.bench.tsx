import {
  act,
  fireEvent,
  screen,
  WorkbenchShell,
  deliverWorkspace,
  loadingStore,
  measure,
  profiled,
  recordSample,
  stallServer,
  textArea,
  unmountAll,
} from './harness';
import { test } from 'vitest';
import { RunDetail } from '../../src/features/margin/RunDetail';
import { select, setView, startEditing } from '../../src/store/actions';
import { getState, setFiles, setState } from '../../src/store/store';
import { editedFiles, eventsFixture, runsFixture, SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };
const rounds = (iterations: number) => ({ iterations, warmupIterations: 1, time: 0, warmupTime: 0 });

for (const size of SIZES) {
  const files = specFiles(size);

  test(`Document at ${size.words}`, async ({ bench }) => {
    await bench(
      `opening a workspace into the document at ${size.words}`,
      () => {
        unmountAll();
        loadingStore({ layout: 'page' });
        profiled(<WorkbenchShell />);
        recordSample(`open document ${size.label}`, measure(() => deliverWorkspace(files)));
      }
    ).run(ONCE);

    const refs = getState().spec.sections.map((section) => section.ref);
    const target = refs[0];
    act(() => select(target));

    let revision = 0;
    await bench(
      `saving an edit to the selected section at ${size.words}`,
      () => {
        revision++;
        recordSample(`save edit ${size.label}`, measure(() => setFiles(editedFiles(files, 0, revision))));
      }
    ).run(rounds(size.label === '100x100' ? 2 : 4));

    act(() => startEditing(target));
    const base = getState().editSession?.actor.getSnapshot().context.body ?? '';
    let typed = 0;
    await bench(
      `typing a character into the selected section's editor at ${size.words}`,
      () => {
        typed++;
        recordSample(
          `type char ${size.label}`,
          measure(() => fireEvent.change(textArea('Text'), { target: { value: `${base}${'x'.repeat((typed % 5) + 1)}` } }))
        );
      }
    ).run(rounds(size.label === '100x100' ? 3 : 8));
    act(() => {
      getState().editSession?.actor.send({ type: 'ESCAPE' });
      getState().editSession?.actor.send({ type: 'DISCARD' });
    });

    const run = runsFixture(1, [target])[0];
    act(() => setState({ runs: [run], openRunId: run.id }));
    profiled(<RunDetail run={run} readOnly={false} />);
    act(() => fireEvent.click(screen.getByRole('tab', { name: 'Log' })));

    let seeded = 200;
    act(() => setState({ liveEvents: { [run.id]: eventsFixture(seeded) } }));
    let seq = seeded;
    await bench(
      `a run event arriving while 200 lines are shown at ${size.words}`,
      () => {
        const event = eventsFixture(1, seq++)[0];
        recordSample(
          `stream event 200 ${size.label}`,
          measure(() => setState((s) => ({ liveEvents: { ...s.liveEvents, [run.id]: [...(s.liveEvents[run.id] ?? []), event] } })), { count: false })
        );
      }
    ).run(rounds(size.label === '100x100' ? 3 : 8));

    seeded = 800;
    act(() => setState({ liveEvents: { [run.id]: eventsFixture(seeded) } }));
    seq = seeded;
    await bench(
      `a run event arriving while 800 lines are shown at ${size.words}`,
      () => {
        const event = eventsFixture(1, seq++)[0];
        recordSample(
          `stream event 800 ${size.label}`,
          measure(() => setState((s) => ({ liveEvents: { ...s.liveEvents, [run.id]: [...(s.liveEvents[run.id] ?? []), event] } })), { count: false })
        );
      }
    ).run(rounds(size.label === '100x100' ? 3 : 6));

    const compared = runsFixture(2, [target]).map((candidate, index) => ({ ...candidate, id: `compared-${index}` }));
    act(() => setState((s) => ({ runs: [...compared, ...s.runs], compareIds: compared.map((candidate) => candidate.id) })));

    await bench(
      `switching from the document to a comparison at ${size.words}`,
      () => {
        recordSample(`switch to compare ${size.label}`, measure(() => setView('compare')));
      }
    ).run(ONCE);

    await bench(
      `switching from a comparison back to the document at ${size.words}`,
      () => {
        recordSample(`switch to document ${size.label}`, measure(() => setView('document')));
      }
    ).run(ONCE);
  }, 3_600_000);
}
