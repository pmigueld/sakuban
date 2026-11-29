import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { cleanup, render } from '@testing-library/react';
import { describe, expect, test, vi } from 'bun:test';


vi.mock('../../store/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/actions')>()),
  loadWorkspace: vi.fn(async () => undefined),
  connect: vi.fn(() => () => undefined),
}));

import App from '../../App';
import type { RecentFolder } from '../../desktop/bridge';
import { Welcome } from '../../features/shell/Welcome';
import { resetState } from '../../store/store';

const PAGE_INKS = ['text-ink', 'text-ink-2', 'text-ink-3', 'text-bad', 'text-ok', 'text-warn', 'text-info'];

const plain = fc.string({ maxLength: 24 });

const arbitraryRecent: fc.Arbitrary<RecentFolder[]> = fc.array(
  fc.record({ name: plain, path: fc.string({ maxLength: 40 }) }),
  { maxLength: 4 }
);

function pageInksOutsideASheet(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll('*'))
    .filter((element) => PAGE_INKS.some((name) => element.classList.contains(name)))
    .filter((element) => element.closest('.app-note') === null)
    .map((element) => element.outerHTML.slice(0, 120));
}

describe('close six findings from review of the rebuilt interface (a1e6c45)', () => {
  test('the welcome page sets the page’s inks on a sheet laid on the desk, whatever it has to say', () => {
    fc.assert(
      fc.property(plain, fc.option(plain, { nil: null }), arbitraryRecent, (error, note, recent) => {
        const { container } = render(
          <div className="app-state">
            <Welcome state={{ workspace: null, recent, error, note, session: 1 }} />
          </div>
        );
        try {
          expect(container.querySelector('.app-state .welcome .app-note'), 'the welcome words are on a sheet').not.toBeNull();
          expect(pageInksOutsideASheet(container.querySelector('.app-state')!), `error ${error}, recent ${recent.length}`).toEqual([]);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 8 }
    );
  });

  test('the loading and error states write on a sheet, not straight on the desk', () => {
    const phases = ['loading', 'error'] as const;
    fc.assert(
      fc.property(plain, (error) => {
        for (const phase of phases) {
          resetState({ phase, error });
          const { container } = render(<App />);
          try {
            const state = container.querySelector('.app-state');
            expect(state, `the ${phase} state fills the window`).not.toBeNull();
            expect(pageInksOutsideASheet(state!), `phase ${phase}`).toEqual([]);
            if (phase === 'error') expect(state!.querySelector('.app-note'), 'the error is on a sheet').not.toBeNull();
          } finally {
            cleanup();
          }
        }
      }),
      { numRuns: 2 }
    );
  });
});
