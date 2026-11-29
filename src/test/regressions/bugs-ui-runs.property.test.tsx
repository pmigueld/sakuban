import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { buildWorkspace, hashText, type Run, type RunStatus, type SpecFileData } from '../../core';
import { SectionBlock } from '../../features/document/SectionBlock';
import { RUN_STATUS_LABEL, sectionRunStatus } from '../../lib/runs';

vi.setConfig({ testTimeout: 30_000 });

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });
const spec = buildWorkspace([file('01-one.md', ['# Alpha', 'One.', '## Beta', 'Two.', ''].join('\n\n'))]);
const chapter = spec.chapters[0];
const section = chapter.sections[1];

const statusArb: fc.Arbitrary<RunStatus> = fc.constantFrom('queued', 'running', 'succeeded', 'failed', 'cancelled');
const runsOf = (statuses: RunStatus[]): Run[] => statuses.map((status, index) => ({ id: String(index), status }) as Run);
const countLabel = (count: number) => `${count} run${count === 1 ? '' : 's'}`;

afterEach(cleanup);

describe("say what a section's runs did, and leave Compare by any view (e2c06f5)", () => {
  it('summarizes any list of runs as running, else queued, else whatever the newest ended as', () => {
    fc.assert(
      fc.property(fc.array(statusArb, { maxLength: 6 }), (statuses) => {
        const expected = statuses.includes('running') ? 'running' : statuses.includes('queued') ? 'queued' : (statuses[0] ?? null);
        expect(sectionRunStatus(runsOf(statuses))).toBe(expected);
      }),
      { numRuns: 60 }
    );
  });

  it('pairs the dot of the summary with its word for any list of runs', () => {
    fc.assert(
      fc.property(fc.array(statusArb, { minLength: 1, maxLength: 6 }), (statuses) => {
        const status = sectionRunStatus(runsOf(statuses))!;
        const label = countLabel(statuses.length);
        const word = RUN_STATUS_LABEL[status].toLowerCase();
        const { container } = render(
          <SectionBlock chapter={chapter} section={section} mark={null} dim={false} editor={null} readOnly runCount={statuses.length} runStatus={status} />
        );
        const button = container.querySelector<HTMLElement>('.sec-runs')!;
        expect(button.querySelector('.ui-dot')!.getAttribute('data-run')).toBe(status);
        expect(button.textContent).toBe(`${label} · ${word}`);
        expect(button.getAttribute('title')).toBe(`${label}, ${word}. Show this section's runs.`);
        cleanup();
      }),
      { numRuns: 30 }
    );
  });
});
