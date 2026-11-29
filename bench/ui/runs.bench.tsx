import { measure, profiled, readyStore, recordSample, stallServer, unmountAll } from './harness';
import { test } from 'bun:test';
import { RunsTab } from '../../src/features/margin/RunsTab';
import { buildWorkspace } from '../../src/core';
import { getState, setState } from '../../src/store/store';
import { runsFixture, SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };
const rounds = (iterations: number) => ({ iterations, warmupIterations: 1, time: 0, warmupTime: 0 });

for (const size of SIZES) {
  const files = specFiles(size);
  const first = buildWorkspace(files).sections[0].ref;

  test(`Runs tab at ${size.words}`, async ({ bench }) => {
    readyStore(files);
    const section = getState().spec.sectionByRef.get(first);
    if (!section) throw new Error('no first section');
    setState({ runs: runsFixture(200, [first]) });

    await bench(
      `opening the Runs tab with 200 runs at ${size.words}`,
      () => {
        unmountAll();
        recordSample(`runs tab open ${size.label}`, measure(() => profiled(<RunsTab section={section} readOnly={false} />)));
      }
    ).run(ONCE);

    let arrived = 0;
    await bench(
      `a run arriving in the Runs tab with 200 runs at ${size.words}`,
      () => {
        arrived++;
        const run = { ...runsFixture(1, [first])[0], id: `arrived-${arrived}`, createdAt: new Date(Date.parse('2026-11-02T09:00:00Z') + arrived * 1000).toISOString() };
        recordSample(`runs tab arrival ${size.label}`, measure(() => setState((s) => ({ runs: [run, ...s.runs] })), { count: false }));
      }
    ).run(rounds(size.label === '100x100' ? 4 : 8));
  }, 3_600_000);
}
