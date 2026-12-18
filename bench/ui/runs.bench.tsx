import { handleServerEvent } from '../../src/store/actions';
import { RunDetail } from '../../src/features/margin/RunDetail';
import { sizedViewport } from './columns.bench';
import { measuredColumn } from './contents.bench';
import { ColumnsView } from '../../src/features/columns/ColumnsView';
import { Contents } from '../../src/features/contents/Contents';
import { bench, group } from 'mitata';
import { act, measure, profiled, readyStore, recordSample, sampled, stallServer, unmountAll, memo } from './harness';
import { RunsTab } from '../../src/features/margin/RunsTab';
import { buildWorkspace } from '../../src/core';
import { getState, setState } from '../../src/store/store';
import { runsFixture, SIZES, specFiles } from './fixtures';

export function registerRunsBenchmarks(): void {
  stallServer();

  bench('stream 10000 run events with Log open', function* () {
    readyStore(specFiles(SIZES[0]));
    const run = { ...runsFixture(1, [getState().spec.sections[0].ref])[0], status: 'running' as const, finishedAt: null, endReason: null };
    const events = Array.from({ length: 10000 }, (_, seq) => ({ seq, kind: 'text' as const, text: String(seq), at: run.createdAt }));
    yield sampled(() => {
      unmountAll();
      setState({ runs: [run], liveEvents: {} });
      profiled(<RunDetail run={run} readOnly />);
      const timing = measure(() => {
        for (const event of events) handleServerEvent({ type: 'run-event', runId: run.id, event });
      });
      recordSample('stream 10000', timing);
      unmountAll();
      return timing;
    });
  });

  for (const size of SIZES) {
    const files = memo(() => specFiles(size));
    const first = memo(() => buildWorkspace(files()).sections[0].ref);

    group(`Runs tab at ${size.words}`, () => {
      if (size.label === '100x100') {
        bench('usage heartbeat in Contents and Columns 100x100', function* () {
          unmountAll();
          const restoreColumns = sizedViewport();
          const restoreContents = measuredColumn();
          try {
            readyStore(files(), { contentsOpen: true });
            const run = { ...runsFixture(1, [first()])[0], status: 'running' as const };
            setState({ runs: [run] });
            profiled(<><Contents readOnly={false} /><ColumnsView readOnly={false} /></>);
            let tokens = 0;
            yield sampled(() => {
              const updated = { ...run, usage: { ...run.usage, inputTokens: ++tokens } };
              const timing = measure(() => setState((s) => ({ runs: s.runs.map((r) => r.id === updated.id ? updated : r) })));
              recordSample('usage heartbeat 100x100', timing);
              return timing;
            });
          } finally {
            unmountAll();
            restoreContents();
            restoreColumns();
          }
        });
      }

      bench(`opening the Runs tab with 200 runs at ${size.words}`, function* () {
        readyStore(files());
        const section = getState().spec.sectionByRef.get(first());
        if (!section) throw new Error('no first section');
        setState({ runs: runsFixture(200, [first()]) });
        yield sampled(() => {
          unmountAll();
          const timing = measure(() => profiled(<RunsTab section={section} readOnly={false} />));
          recordSample(`runs tab open ${size.label}`, timing);
          return timing;
        });
      });

      bench(`a run arriving in the Runs tab with 200 runs at ${size.words}`, function* () {
        readyStore(files());
        const section = getState().spec.sectionByRef.get(first());
        if (!section) throw new Error('no first section');
        let arrived = 0;
        yield sampled(() => {
          unmountAll();
          act(() => setState({ runs: runsFixture(200, [first()]) }));
          profiled(<RunsTab section={section} readOnly={false} />);
          arrived++;
          const run = { ...runsFixture(1, [first()])[0], id: `arrived-${arrived}`, createdAt: new Date(Date.parse('2026-11-02T09:00:00Z') + arrived * 1000).toISOString() };
          const timing = measure(() => setState((s) => ({ runs: [run, ...s.runs] })), { count: false });
          recordSample(`runs tab arrival ${size.label}`, timing);
          return timing;
        });
      });
    });
  }
}
