import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { IncomingEntry, ProposalDecision, SpecFileData, chapterKeyOf, hashText, listProposals } from '../../core';
import { incomingViewOf } from '../../features/incoming/view';

const PATH = '01-intro.md';
const CHAPTER_KEY = chapterKeyOf(PATH);

interface Item {
  id: string;
  title: string;
  body: string;
}

type Op =
  | { kind: 'change'; index: number; body: string }
  | { kind: 'add'; index: number; id: string; body: string }
  | { kind: 'remove'; index: number };

const BODIES = ['Alpha.', 'Beta.', 'Gamma.', 'Delta.'];

function baseItems(): Item[] {
  return ['s0', 's1', 's2'].map((id, index) => ({ id, title: `Section ${id}`, body: BODIES[index] }));
}

function apply(items: Item[], ops: Op[]): Item[] {
  let next = items.map((item) => ({ ...item }));
  for (const op of ops) {
    if (op.kind === 'change' && next.length > 0) {
      const at = op.index % next.length;
      next[at] = { ...next[at], body: op.body };
    } else if (op.kind === 'add') {
      const at = Math.min(op.index, next.length);
      next.splice(at, 0, { id: op.id, title: `Section ${op.id}`, body: op.body });
    } else if (op.kind === 'remove' && next.length > 1) {
      next.splice(op.index % next.length, 1);
    }
  }
  return next;
}

function render(items: Item[]): string {
  const lines = ['# Chapter <!-- section:id="root" -->', '', 'The chapter in one line.'];
  for (const item of items) {
    lines.push('', `## ${item.title} <!-- section:id="${item.id}" -->`, '', item.body);
  }
  return lines.join('\n');
}

const opsArbitrary: fc.Arbitrary<Op[]> =
  fc.array(
    fc.oneof(
      fc.record({ kind: fc.constant('change' as const), index: fc.nat(), body: fc.constantFrom(...BODIES) }),
      fc.record({ kind: fc.constant('add' as const), index: fc.nat(), body: fc.constantFrom(...BODIES) }),
      fc.record({ kind: fc.constant('remove' as const), index: fc.nat() })
    ),
    { maxLength: 3 }
  ).map((ops) => ops.map((op, index): Op => (op.kind === 'add' ? { ...op, id: `p${index}` } : op)));

const file = (content: string): SpecFileData => ({ path: PATH, content, hash: hashText(content), mtimeMs: 0 });

function viewOf(base: string, proposed: string, current: string, decisions: Record<string, ProposalDecision> = {}) {
  const entry: IncomingEntry = { id: 'entry-1', path: PATH, base, proposed, who: 'agent-x', when: new Date(0).toISOString() };
  return {
    entry,
    view: incomingViewOf({ files: [file(current)], incoming: [entry], incomingDecisions: { 'entry-1': decisions } }),
  };
}

function places(view: ReturnType<typeof incomingViewOf>, entry: IncomingEntry): string[] {
  const found: string[] = [];
  for (const [ref, entries] of view.sections) if (entries.some((known) => known.id === entry.id)) found.push(`section ${ref}`);
  for (const [path, entries] of view.chapters) if (entries.some((known) => known.id === entry.id)) found.push(`chapter ${path}`);
  for (const [path, entries] of view.created) if (entries.some((known) => known.id === entry.id)) found.push(`created ${path}`);
  return found;
}

describe('a queued change is reachable from the page', () => {
  it('shows a section an entry adds beside the section it is inserted before, and an addition at the end on the chapter', () => {
    const base = render(baseItems());
    const sections = baseItems();
    sections.splice(1, 0, { id: 'added', title: 'Section added', body: 'Fresh.' });
    sections.push({ id: 'appended', title: 'Section appended', body: 'Also fresh.' });
    const proposed = render(sections);
    const { entry, view } = viewOf(base, proposed, base);

    expect(view.sections.get(`${CHAPTER_KEY}#s1`)?.map((known) => known.id)).toContain(entry.id);
    expect(view.chapters.get(PATH)?.map((known) => known.id)).toContain(entry.id);
  });

  it('never drops an open proposal, whatever a program queued', () => {
    fc.assert(
      fc.property(opsArbitrary, opsArbitrary, fc.array(fc.boolean(), { maxLength: 6 }), fc.boolean(), (theirs, mine, decidedFlags, beyondDecided) => {
        const base = render(baseItems());
        const proposed = render(apply(baseItems(), theirs));
        const current = render(apply(baseItems(), mine));
        const set = listProposals([{ path: PATH, base, proposed }], () => current);
        const decisions: Record<string, ProposalDecision> = {};
        set.proposals.forEach((proposal, index) => {
          if (decidedFlags[index] === true) decisions[proposal.key] = 'declined';
        });
        if (beyondDecided && set.beyond.length > 0) decisions.beyond = 'declined';
        const { entry, view } = viewOf(base, proposed, current, decisions);
        const open = set.proposals.filter((proposal) => decisions[proposal.key] === undefined);
        const beyondOpen = set.beyond.length > 0 && decisions.beyond === undefined;
        const shown = places(view, entry);

        if (open.length === 0 && !beyondOpen) {
          expect(shown, `${JSON.stringify(set)}`).toEqual([]);
          return;
        }
        expect(shown.length, JSON.stringify(set)).toBeGreaterThan(0);
        for (const proposal of open) {
          const ref = `${chapterKeyOf(proposal.path)}#${proposal.sectionId}`;
          if (proposal.kind === 'new-chapter') {
            expect(view.created.get(proposal.path)?.some((known) => known.id === entry.id), JSON.stringify(proposal)).toBe(true);
          } else if (proposal.kind === 'remove-chapter') {
            expect(view.chapters.get(proposal.path)?.some((known) => known.id === entry.id), JSON.stringify(proposal)).toBe(true);
          } else if (proposal.kind === 'add' && proposal.beforeId !== null) {
            expect(view.sections.get(`${chapterKeyOf(proposal.path)}#${proposal.beforeId}`)?.some((known) => known.id === entry.id), JSON.stringify(proposal)).toBe(true);
          } else if (proposal.kind === 'add') {
            expect(view.chapters.get(proposal.path)?.some((known) => known.id === entry.id), JSON.stringify(proposal)).toBe(true);
          } else {
            expect(view.sections.get(ref)?.some((known) => known.id === entry.id), JSON.stringify(proposal)).toBe(true);
          }
        }
        if (beyondOpen) expect(view.chapters.get(entry.path)?.some((known) => known.id === entry.id)).toBe(true);
        for (const ref of view.sections.keys()) {
          const [key, id] = ref.split('#');
          expect(key).toBe(CHAPTER_KEY);
          expect(current).toContain(`section:id="${id}"`);
        }
        for (const path of view.chapters.keys()) {
          expect(path === entry.path || view.created.has(path)).toBe(true);
        }
        for (const path of view.created.keys()) expect(path).not.toBe(PATH);
      }),
      { numRuns: 200 }
    );
  });
});
