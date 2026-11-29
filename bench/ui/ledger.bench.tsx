import { WorkbenchShell, deliverWorkspace, loadingStore, measure, profiled, recordSample, stallServer, unmountAll } from './harness';
import { test } from 'vitest';
import { buildWorkspace } from '../../src/core';
import { setState } from '../../src/store/store';
import { runsFixture, SIZES, specFiles } from './fixtures';

stallServer();

const ONCE = { iterations: 1, warmupIterations: 0, time: 0, warmupTime: 0 };

for (const size of SIZES) {
  const files = specFiles(size);
  const refs = buildWorkspace(files)
    .sections.slice(0, 4)
    .map((section) => section.ref);

  test(`Ledger at ${size.words}`, async ({ bench }) => {
    const runs = runsFixture(200, refs);
    await bench(
      `opening a workspace into the ledger at ${size.words}`,
      () => {
        unmountAll();
        loadingStore({ view: 'ledger' });
        setState({ runs, runsAvailable: { available: true, reason: null } });
        profiled(<WorkbenchShell />);
        recordSample(`open ledger ${size.label}`, measure(() => deliverWorkspace(files)));
      }
    ).run(ONCE);
  }, 3_600_000);
}
