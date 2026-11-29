import { describe, expect, it, vi } from 'bun:test';
import { mocked } from '../mocks';
import fc from 'fast-check';
import type { Proposal, WriteFileRequest } from '../../core';
import { deleteSection, listProposals, parseChapter, subtreeSource } from '../../core';

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api: { ...original.api, writeFile: vi.fn(), deleteFile: vi.fn() } };
});

import { api } from '../../api/client';
import { applyProposal } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';
import { chapterSources, file, flush } from './bugs-store-arbitraries';

const PATH = '01-doc.md';
const AUTHOR_LINE = 'An author sentence written after the proposal was read.';

type Mutation = { at: number; kind: 'insert' | 'delete' };

const mutation: fc.Arbitrary<Mutation> = fc.record({
  at: fc.nat(),
  kind: fc.constantFrom<Mutation['kind']>('insert', 'delete'),
});

function authoredEdit(content: string, change: Mutation): string {
  const lines = content.split('\n');
  const index = change.at % (lines.length + 1);
  if (change.kind === 'insert') return [...lines.slice(0, index), AUTHOR_LINE, ...lines.slice(index)].join('\n');
  const removable = lines.map((line, at) => ({ line, at })).filter(({ line }) => !/^ {0,3}#{1,6}(\s|$)/.test(line));
  if (removable.length === 0) return content;
  const victim = removable[change.at % removable.length].at;
  return [...lines.slice(0, victim), ...lines.slice(victim + 1)].join('\n');
}

function removalProposal(content: string, pick: number): { proposal: Proposal | null; sectionId: string } {
  const chapter = parseChapter({ path: PATH, content });
  if (chapter.sections.length === 0) return { proposal: null, sectionId: '' };
  const section = chapter.sections[pick % chapter.sections.length];
  const proposed = deleteSection(chapter, section);
  const listed = listProposals([{ path: PATH, base: content, proposed }], () => content).proposals;
  return { proposal: listed.find((candidate) => candidate.kind === 'remove' && candidate.sectionId === section.id) ?? null, sectionId: section.id };
}

describe('a removal checks the text the author saw before deleting it (fff885a)', () => {
  it('removes the section only while its text is still the text the proposal was read against', async () => {
    await fc.assert(
      fc.asyncProperty(chapterSources, fc.nat(), mutation, async (content, pick, change) => {
        const { proposal, sectionId } = removalProposal(content, pick);
        fc.pre(proposal !== null);
        const authored = authoredEdit(content, change);
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        setFiles([file(PATH, authored)]);
        mocked(api.writeFile).mockReset();
        mocked(api.writeFile).mockImplementation(async (body: WriteFileRequest) => ({ file: file(body.path, body.content) }));

        const live = parseChapter({ path: PATH, content: authored });
        const section = live.sections.find((candidate) => candidate.id === sectionId);
        const stillAsRead = section !== undefined && subtreeSource(live, section) === proposal.current;

        await applyProposal(proposal);
        await flush();

        if (stillAsRead) {
          expect(api.writeFile).toHaveBeenCalledTimes(1);
          expect(mocked(api.writeFile).mock.calls[0][0].content).toBe(deleteSection(live, section));
        } else {
          expect(api.writeFile).not.toHaveBeenCalled();
          expect(getState().files[0].content).toBe(authored);
          expect(getState().spec.chapterByKey.get('01-doc')?.content).toBe(authored);
          if (section) expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/has changed, so it was not applied/);
        }
        return true;
      }),
      { numRuns: 60 }
    );
  });
});
