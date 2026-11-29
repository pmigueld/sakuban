import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { buildWorkspace, hashText, type SpecFileData } from '../../core';
import { sectionMenu } from '../../features/document/SectionBlock';
import { TopBar } from '../../features/shell/TopBar';
import { getState, resetState } from '../../store/store';

vi.setConfig({ testTimeout: 30_000 });

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const appearance = () => ({
  theme: 'modern' as const,
  mode: 'system' as const,
  palette: 'neutral' as const,
  accent: 'blue' as const,
  onTheme: vi.fn(),
  onMode: vi.fn(),
  onPalette: vi.fn(),
  onAccent: vi.fn(),
});

const VIEWS = ['document', 'ledger', 'compare'] as const;
const LAYOUTS = ['columns', 'page'] as const;
const OPTIONS = [
  ['Columns', 'document', 'columns'],
  ['Document', 'document', 'page'],
  ['Ledger', 'ledger', null],
] as const;

function setStore(view: (typeof VIEWS)[number], layout: (typeof LAYOUTS)[number]): void {
  resetState({ phase: 'ready', view, layout });
}

afterEach(cleanup);

describe("say what a section's runs did, and leave Compare by any view (e2c06f5)", () => {
  it('shows exactly the view in use as chosen, and none while Compare is open', () => {
    fc.assert(
      fc.property(fc.constantFrom(...VIEWS), fc.constantFrom(...LAYOUTS), (view, layout) => {
        setStore(view, layout);
        render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
        const group = screen.getByRole('radiogroup', { name: 'View' });
        const checked = group.querySelectorAll('[data-checked], [aria-checked="true"]');
        expect(checked).toHaveLength(view === 'compare' ? 0 : 1);
        cleanup();
      }),
      { numRuns: 9 }
    );
  });

  it('leaves Compare for whichever view is pressed, from any layout it was opened over', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LAYOUTS), fc.constantFrom(...OPTIONS), (layout, [name, view, choice]) => {
        setStore('compare', layout);
        render(<TopBar readOnly={false} onToggleReadOnly={vi.fn()} {...appearance()} />);
        const group = screen.getByRole('radiogroup', { name: 'View' });
        fireEvent.click(within(group).getByRole('radio', { name }));
        expect(getState().view).toBe(view);
        if (choice !== null) expect(getState().layout).toBe(choice);
        else expect(getState().layout).toBe(layout);
        cleanup();
      }),
      { numRuns: 18 }
    );
  });

  it('offers a subsection under every heading but the sixth level', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), (level) => {
        const headings = Array.from({ length: level }, (_, index) => `${'#'.repeat(index + 1)} Part ${index}`);
        const spec = buildWorkspace([file('01-deep.md', headings.join('\n\n'))]);
        const deepest = spec.sections[spec.sections.length - 1];
        expect(deepest.level).toBe(level);
        const item = sectionMenu(deepest).find((menuItem) => menuItem.label === 'Add subsection');
        expect(Boolean(item?.disabled)).toBe(level >= 6);
      }),
      { numRuns: 6 }
    );
  });
});
