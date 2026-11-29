import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  Proposal,
  ProposalFile,
  deleteSection,
  insertSource,
  listProposals,
  parseChapter,
  replaceSectionSource,
  sectionInChapter,
  sectionSource,
  subtreeSource,
} from '../../core';

const PROPOSAL_RUNS = 150;

interface DocSection {
  id: string;
  level: number;
  title: string;
  body: string;
  status: string | null;
}

const BASE: DocSection[] = [
  { id: 'alpha', level: 2, title: 'Alpha', body: 'Body alpha.', status: null },
  { id: 'beta', level: 3, title: 'Beta', body: 'Body beta.', status: null },
  { id: 'gamma', level: 2, title: 'Gamma', body: 'Body gamma.', status: null },
  { id: 'delta', level: 2, title: 'Delta', body: 'Body delta.', status: null },
];

const EXTRA: DocSection = { id: 'epsilon', level: 2, title: 'Epsilon', body: 'Body epsilon.', status: null };

function render(sections: readonly DocSection[], opening = ''): string {
  const lines = ['---', 'title: Chapter', '---', '', opening, '', '# Chapter <!-- section:id="chapter" -->', ''];
  for (const section of sections) {
    const status = section.status ? ` status="${section.status}"` : '';
    lines.push(`${'#'.repeat(section.level)} ${section.title} <!-- section:id="${section.id}"${status} -->`, '', section.body, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

type Fate = 'keep' | 'run' | 'author' | 'remove';

function bodyFor(section: DocSection, fate: Fate): string {
  if (fate === 'run') return `${section.body.replace(/\.$/, '')}, by the run.`;
  if (fate === 'author') return `${section.body.replace(/\.$/, '')}, by the author.`;
  return section.body;
}

function sectionsFrom(fates: readonly Fate[], extraAt: number | null): DocSection[] {
  const kept = BASE.map((section, index) => ({ section, fate: fates[index], index })).filter((entry) => entry.fate !== 'remove');
  const result: DocSection[] = [];
  for (const entry of kept) {
    if (extraAt !== null && entry.index === extraAt) result.push(EXTRA);
    result.push({ ...entry.section, body: bodyFor(entry.section, entry.fate), status: null });
  }
  if (extraAt === BASE.length) result.push(EXTRA);
  return result;
}

function proposalFor(base: DocSection[], proposed: DocSection[], now: DocSection[], opening = ''): ReturnType<typeof listProposals> {
  return listProposals([{ path: '01-chapter.md', base: render(base, opening), proposed: render(proposed) }], () => render(now));
}

function byKey(proposals: readonly Proposal[], key: string): Proposal | undefined {
  return proposals.find((proposal) => proposal.key === key);
}


const TIMEOUT = 30_000;

describe('proposal invariants', () => {
  it('offers every section once, and each proposal’s current and proposed text are the ones accepting would use', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Fate>('keep', 'run', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.constantFrom<Fate>('keep', 'author', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }),
        (theirs, mine, extraAt) => {
          const base = BASE;
          const proposed = sectionsFrom(theirs, extraAt);
          const now = sectionsFrom(mine, null);
          const { proposals } = proposalFor(base, proposed, now);
          const keys = proposals.map((proposal) => proposal.key);
          expect(new Set(keys).size).toBe(keys.length);
          const theirsChapter = parseChapter({ path: '01-chapter.md', content: render(proposed) });
          const mineChapter = parseChapter({ path: '01-chapter.md', content: render(now) });
          const baseChapter = parseChapter({ path: '01-chapter.md', content: render(base) });
          for (const proposal of proposals) {
            expect(proposal.path).toBe('01-chapter.md');
            if (proposal.kind === 'change') {
              const theirSection = sectionInChapter(theirsChapter, proposal.sectionId!)!;
              const mineSection = sectionInChapter(mineChapter, proposal.sectionId!)!;
              expect(proposal.proposed).toBe(sectionSource(theirsChapter, theirSection));
              expect(proposal.current).toBe(sectionSource(mineChapter, mineSection));
              expect(proposal.current).not.toBe(proposal.proposed);
              const baseSection = sectionInChapter(baseChapter, proposal.sectionId!);
              expect(proposal.base).toBe(baseSection ? sectionSource(baseChapter, baseSection) : '');
              expect(proposal.edited).toBe(!baseSection || proposal.current !== proposal.base);
            } else if (proposal.kind === 'add') {
              const theirSection = sectionInChapter(theirsChapter, proposal.key.split('#')[1])!;
              expect(proposal.sectionId).toBeNull();
              expect(proposal.current).toBe('');
              expect(proposal.proposed).toBe(sectionSource(theirsChapter, theirSection));
              expect(proposal.insert).not.toBeNull();
              expect(proposal.insert!).toContain(`section:id="${theirSection.id}"`);
            } else if (proposal.kind === 'remove') {
              expect(proposal.proposed).toBe('');
              expect(proposal.insert).toBeNull();
              const mineSection = sectionInChapter(mineChapter, proposal.sectionId!)!;
              expect(proposal.current).toBe(subtreeSource(mineChapter, mineSection));
              const baseSection = sectionInChapter(baseChapter, proposal.sectionId!);
              expect(proposal.base).toBe(subtreeSource(baseChapter, baseSection!));
              expect(proposal.edited).toBe(proposal.current !== proposal.base);
            } else {
              expect(['new-chapter', 'remove-chapter']).toContain(proposal.kind);
            }
          }
        }
      ),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('a change proposal is accepted by replacing exactly that section, and the result is the run’s text', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Fate>('keep', 'run', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.constantFrom<Fate>('keep', 'author', 'remove'), { minLength: 4, maxLength: 4 }),
        (theirs, mine) => {
          const proposed = sectionsFrom(theirs, null);
          const now = sectionsFrom(mine, null);
          const { proposals } = proposalFor(BASE, proposed, now);
          const mineChapter = parseChapter({ path: '01-chapter.md', content: render(now) });
          for (const proposal of proposals.filter((candidate) => candidate.kind === 'change')) {
            const section = sectionInChapter(mineChapter, proposal.sectionId!)!;
            const out = replaceSectionSource(mineChapter, section, proposal.proposed);
            const after = parseChapter({ path: '01-chapter.md', content: out });
            const accepted = sectionInChapter(after, proposal.sectionId!);
            expect(accepted).not.toBeNull();
            expect(sectionSource(after, accepted!)).toBe(proposal.proposed);
            for (const other of mineChapter.sections) {
              if (other.id === proposal.sectionId) continue;
              const remaining = sectionInChapter(after, other.id);
              if (remaining) expect(sectionSource(after, remaining)).toBe(sectionSource(mineChapter, other));
            }
          }
        }
      ),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('an addition is accepted at the place the run had it, and becomes the run’s text', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Fate>('keep', 'run', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.constantFrom<Fate>('keep', 'author', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }),
        (theirs, mine, extraAt) => {
          const proposed = sectionsFrom(theirs, extraAt);
          const now = sectionsFrom(mine, null);
          const { proposals } = proposalFor(BASE, proposed, now);
          const mineChapter = parseChapter({ path: '01-chapter.md', content: render(now) });
          for (const proposal of proposals.filter((candidate) => candidate.kind === 'add')) {
            const before = proposal.beforeId ? sectionInChapter(mineChapter, proposal.beforeId) : null;
            if (proposal.beforeId) expect(before).not.toBeNull();
            const out = insertSource(mineChapter, before, proposal.insert!);
            const after = parseChapter({ path: '01-chapter.md', content: out });
            const accepted = after.sections.find((section) => sectionSource(after, section) === proposal.proposed);
            expect(accepted).toBeDefined();
            const position = after.sections.indexOf(accepted!);
            if (before) {
              const anchor = after.sections.findIndex((section) => section.id === before.id);
              expect(position + 1).toBe(anchor);
            } else {
              expect(position).toBe(after.sections.length - 1);
            }
            const others = after.sections.filter((section) => section !== accepted);
            expect(others.map((section) => section.id)).toEqual(mineChapter.sections.map((section) => section.id));
          }
        }
      ),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('accepting a removal deletes exactly the subtree the proposal showed', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Fate>('keep', 'run', 'remove'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.constantFrom<Fate>('keep', 'author', 'remove'), { minLength: 4, maxLength: 4 }),
        (theirs, mine) => {
          const proposed = sectionsFrom(theirs, null);
          const now = sectionsFrom(mine, null);
          const { proposals } = proposalFor(BASE, proposed, now);
          const mineChapter = parseChapter({ path: '01-chapter.md', content: render(now) });
          for (const proposal of proposals.filter((candidate) => candidate.kind === 'remove')) {
            const section = sectionInChapter(mineChapter, proposal.sectionId!)!;
            const after = parseChapter({ path: '01-chapter.md', content: deleteSection(mineChapter, section) });
            expect(after.sections.map((other) => other.title)).not.toContain(proposal.title);
            for (const other of after.sections) expect(proposal.current).not.toBe(sectionSource(after, other));
          }
        }
      ),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('an author who already has the run’s text is offered nothing, and a review that only changes bodies never leaves the section view', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom<Fate>('keep', 'run'), { minLength: 4, maxLength: 4 }), fc.array(fc.constantFrom<Fate>('keep', 'author'), { minLength: 4, maxLength: 4 }), (bodiesOnly, mine) => {
        const proposed = sectionsFrom(bodiesOnly, null);
        const now = sectionsFrom(mine, null);
        expect(listProposals([{ path: '01-chapter.md', base: render(BASE), proposed: render(proposed) }], () => render(proposed))).toEqual({ proposals: [], beyond: [] });
        expect(proposalFor(BASE, proposed, now).beyond).toEqual([]);
      }),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('marker and status changes that keep the id are not proposals', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('draft', 'ready', 'done', 'in-progress', 'blocked'), { minLength: 4, maxLength: 4 }), (statuses) => {
        const proposed = BASE.map((section, index) => ({ ...section, status: statuses[index] }));
        const file: ProposalFile = { path: '01-chapter.md', base: render(BASE), proposed: render(proposed) };
        expect(listProposals([file], () => render(BASE))).toEqual({ proposals: [], beyond: [] });
        const retitled = BASE.map((section, index) => ({ ...section, status: statuses[index] }));
        expect(listProposals([{ path: '01-chapter.md', base: render(BASE), proposed: render(retitled, 'Opening.') }], () => render(BASE, 'Opening.'))).toEqual({
          proposals: [],
          beyond: [],
        });
      }),
      { numRuns: PROPOSAL_RUNS }
    );
  });

  it('a reorder, a changed opening or a changed frontmatter goes to the file diff instead of section proposals', { timeout: TIMEOUT }, () => {
    const reordered = [BASE[2], BASE[0], BASE[1], BASE[3]];
    expect(proposalFor(BASE, reordered, BASE).beyond).toEqual(['01-chapter.md']);
    const movedOpening = BASE;
    const file: ProposalFile = { path: '01-chapter.md', base: render(BASE), proposed: render(movedOpening, 'A changed opening.') };
    expect(listProposals([file], () => render(BASE, 'An opening.'))).toEqual({ proposals: [], beyond: ['01-chapter.md'] });
    const keptChild = BASE.filter((section) => section.id !== 'alpha');
    expect(proposalFor(BASE, keptChild, BASE).beyond).toEqual(['01-chapter.md']);
  });

  it('offers a new chapter and a removed chapter whole', { timeout: TIMEOUT }, () => {
    const fresh = '# Fresh\n\nText.\n';
    const created = listProposals([{ path: '02-fresh.md', base: null, proposed: fresh }], () => null);
    expect(created.beyond).toEqual([]);
    expect(created.proposals).toEqual([
      expect.objectContaining({ kind: 'new-chapter', key: '02-fresh.md', title: 'Fresh', current: '', proposed: fresh, insert: fresh, beforeId: null, sectionId: null, edited: false }),
    ]);
    const removed = listProposals([{ path: '01-chapter.md', base: render(BASE), proposed: null }], () => render(BASE));
    expect(removed.beyond).toEqual([]);
    expect(removed.proposals).toEqual([
      expect.objectContaining({ kind: 'remove-chapter', key: '01-chapter.md', current: render(BASE), proposed: '', insert: null, sectionId: null, beforeId: null, edited: false }),
    ]);
    const lost = listProposals([{ path: '01-chapter.md', base: render(BASE), proposed: null }], () => null);
    expect(lost).toEqual({ proposals: [], beyond: [] });
    const goneButUnchanged = listProposals([{ path: '01-chapter.md', base: render(BASE), proposed: render(BASE) }], () => null);
    expect(goneButUnchanged).toEqual({ proposals: [], beyond: ['01-chapter.md'] });
  });
});
