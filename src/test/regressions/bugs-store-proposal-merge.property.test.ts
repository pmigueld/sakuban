import { describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import fc from 'fast-check';
import type { WriteFileRequest } from '../../core';
import { listProposals, merge, parseChapter, sectionInChapter, sectionSource } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), deleteFile: vi.fn() } };
});

import { api } from '../../api/client';
import { applyProposal } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';
import { file, flush } from './bugs-store-arbitraries';

const PATH = '01-doc.md';
const RUN_LINE = 'the sentence the run wrote';
const AUTHOR_LINE = 'the sentence the author wrote';

const chapter = (body: readonly string[]): string =>
  ['# Engine <!-- section:id="engine" -->', '', 'Opening.', '', '## Runs <!-- section:id="runs" -->', '', ...body, '', '## Agents <!-- section:id="agents" -->', '', 'Command-line tools.', ''].join('\n');

const replaced = (body: readonly string[], at: number, line: string): string[] => body.map((current, index) => (index === at ? line : current));

const bodyLines = fc.uniqueArray(fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'), { minLength: 3, maxLength: 6 });

describe('accepting a run’s change keeps the author’s edits made since it started', () => {
  it('writes the run’s line and the author’s line when they do not overlap', async () => {
    await fc.assert(
      fc.asyncProperty(bodyLines, fc.nat(), fc.nat(), async (body, first, second) => {
        const runAt = first % body.length;
        const authorAt = (runAt + 1 + (second % (body.length - 1))) % body.length;
        const base = chapter(body);
        const authored = chapter(replaced(body, authorAt, AUTHOR_LINE));
        const proposed = chapter(replaced(body, runAt, RUN_LINE));
        const [proposal] = listProposals([{ path: PATH, base, proposed }], () => authored).proposals;
        expect(proposal?.kind).toBe('change');
        expect(proposal?.key).toBe(`${PATH}#runs`);
        expect(proposal?.edited).toBe(true);
        expect(merge(proposal.base, proposal.current, proposal.proposed).clean).toBe(true);

        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([file(PATH, authored)]);
        mocked(api.writeFile).mockReset();
        mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

        expect(await applyProposal(proposal)).toBe(true);
        await flush();

        expect(api.writeFile).toHaveBeenCalledTimes(1);
        const written = mocked(api.writeFile).mock.calls[0][0].content;
        expect(written).toContain(RUN_LINE);
        expect(written).toContain(AUTHOR_LINE);
        const writtenChapter = parseChapter({ path: PATH, content: written });
        const runs = sectionInChapter(writtenChapter, 'runs');
        expect(runs).not.toBeNull();
        const wanted = replaced(replaced(body, runAt, RUN_LINE), authorAt, AUTHOR_LINE);
        expect(sectionSource(writtenChapter, runs!)).toBe(`## Runs\n\n${wanted.join('\n')}`);
        return true;
      }),
      { numRuns: 40 }
    );
  });

  it('refuses a merged result that would swallow the sections beneath it', async () => {
    const base = '# Engine <!-- section:id="engine" -->\n\n## Runs <!-- section:id="runs" -->\n\nalpha\nbeta\n\n## Agents <!-- section:id="agents" -->\n\nCommand-line tools.\n';
    const current = base.replace('alpha\nbeta', 'alpha\nbeta, edited by the author');
    const proposal = {
      key: `${PATH}#runs`,
      kind: 'change' as const,
      path: PATH,
      sectionId: 'runs',
      title: 'Runs',
      base: '## Runs\n\nalpha\nbeta',
      current: '## Runs\n\nalpha\nbeta, edited by the author',
      proposed: '## Runs\n\n```\nalpha\nbeta',
      insert: null,
      beforeId: null,
      edited: true,
    };

    resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
    setFiles([file(PATH, current)]);
    mocked(api.writeFile).mockReset();

    expect(await applyProposal(proposal)).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/swallow or change other sections/);
    expect(getState().files[0].content).toBe(current);
  });

  it('removes a section the author edited only when the removal is explicitly agreed to', async () => {
    const body = ['alpha', 'beta', 'gamma'];
    const base = chapter(body);
    const authored = base.replace('## Agents <!-- section:id="agents" -->', '## Agents <!-- section:id="agents" -->\n\nA line the author added.');
    const withoutAgents = base.replace('## Agents <!-- section:id="agents" -->\n\nCommand-line tools.\n', '');
    const [proposal] = listProposals([{ path: PATH, base, proposed: withoutAgents }], () => authored).proposals;
    expect(proposal?.kind).toBe('remove');
    expect(proposal?.edited).toBe(true);

    resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
    setFiles([file(PATH, authored)]);
    mocked(api.writeFile).mockReset();
    mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

    expect(await applyProposal(proposal)).toBe(false);
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/would remove those changes too/);
    expect(getState().files[0].content).toBe(authored);

    expect(await applyProposal(proposal, { consentToRemoveEdits: true })).toBe(true);
    expect(getState().files[0].content).not.toContain('A line the author added.');
  });
});
