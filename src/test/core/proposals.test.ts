import { describe, it, expect } from 'vitest';
import { insertSource, listProposals, parseChapter, sectionInChapter } from '../../core';

const BASE = [
  '---',
  'title: Engine',
  '---',
  '',
  '# Engine <!-- section:id="engine" status="ready" -->',
  '',
  'How runs work.',
  '',
  '## Runs',
  '',
  'A run is one model.',
  '',
  '### Lifecycle',
  '',
  'Queued, then running.',
  '',
  '## Agents',
  '',
  'Command-line tools.',
  '',
  '## Old idea',
  '',
  'To be dropped.',
  '',
  '### Detail',
  '',
  'Also dropped.',
  '',
].join('\n');

/** The same chapter as an agent left it: one section reworded, one added, one removed with its subsection. */
const THEIRS = BASE.replace('A run is one model.', 'A run is one model implementing one slice.')
  .replace('## Agents\n', '## Limits <!-- section:id="limits" -->\n\nAt most three at once.\n\n## Agents\n')
  .replace('## Old idea\n\nTo be dropped.\n\n### Detail\n\nAlso dropped.\n', '');

const path = '03-engine.md';
const one = (base: string | null, proposed: string | null, now: string | null) => listProposals([{ path, base, proposed }], () => now);

describe('listProposals', () => {
  it('offers each changed, added and removed section on its own', () => {
    const { proposals, beyond } = one(BASE, THEIRS, BASE);
    expect(beyond).toEqual([]);
    expect(proposals.map((p) => [p.kind, p.key, p.title])).toEqual([
      ['change', '03-engine.md#runs', 'Runs'],
      ['add', '03-engine.md#limits', 'Limits'],
      ['remove', '03-engine.md#old-idea', 'Old idea'],
    ]);
    const [change, add, remove] = proposals;
    expect(change).toMatchObject({ current: '## Runs\n\nA run is one model.', proposed: '## Runs\n\nA run is one model implementing one slice.', edited: false });
    // An addition is shown without its marker but written with it, in front of the section that follows it.
    expect(add).toMatchObject({ proposed: '## Limits\n\nAt most three at once.', insert: '## Limits <!-- section:id="limits" -->\n\nAt most three at once.', beforeId: 'agents' });
    // A removal takes what is beneath the section with it, and is one proposal, not one per subsection.
    expect(remove).toMatchObject({ current: '## Old idea\n\nTo be dropped.\n\n### Detail\n\nAlso dropped.', proposed: '', edited: false });
  });

  it('leaves out what the author already has, and says when the author has edited the text since', () => {
    expect(one(BASE, THEIRS, THEIRS)).toEqual({ proposals: [], beyond: [] });

    const accepted = BASE.replace('A run is one model.', 'A run is one model implementing one slice.');
    expect(one(BASE, THEIRS, accepted).proposals.map((p) => p.kind)).toEqual(['add', 'remove']);

    const mine = BASE.replace('A run is one model.', 'A run is one model, in one worktree.');
    const [change] = one(BASE, THEIRS, mine).proposals;
    expect(change).toMatchObject({ kind: 'change', current: '## Runs\n\nA run is one model, in one worktree.', edited: true });
  });

  it('ignores markers and status, which are not the agent’s to propose', () => {
    const marked = BASE.replace('status="ready"', 'status="done"').replace('## Runs', '## Runs <!-- section:id="runs" -->');
    expect(one(BASE, marked, BASE)).toEqual({ proposals: [], beyond: [] });
  });

  it('offers a new chapter and a removed chapter whole', () => {
    expect(one(null, '# Fresh\n\nText.\n', null).proposals).toEqual([
      expect.objectContaining({ kind: 'new-chapter', key: path, title: 'Fresh', proposed: '# Fresh\n\nText.\n', insert: '# Fresh\n\nText.\n' }),
    ]);
    expect(one(BASE, null, BASE).proposals).toEqual([expect.objectContaining({ kind: 'remove-chapter', key: path, current: BASE, edited: false })]);
    // Already gone here: nothing to offer.
    expect(one(BASE, null, null)).toEqual({ proposals: [], beyond: [] });
  });

  it('points at the file diff for what cannot be taken a section at a time', () => {
    const retitled = THEIRS.replace('title: Engine', 'title: The engine');
    expect(one(BASE, retitled, BASE).beyond).toEqual([path]);
    // The author deleted the chapter after the run started.
    expect(one(BASE, THEIRS, null)).toEqual({ proposals: [], beyond: [path] });
    // The run kept a subsection of a section it removed.
    const keptChild = BASE.replace('## Old idea\n\nTo be dropped.\n\n', '');
    expect(one(BASE, keptChild, BASE)).toEqual({ proposals: [], beyond: [path] });
    // The run moved a section.
    const moved = BASE.replace('## Agents\n\nCommand-line tools.\n\n', '').replace('## Runs', '## Agents\n\nCommand-line tools.\n\n## Runs');
    expect(one(BASE, moved, BASE).beyond).toEqual([path]);
  });
});

describe('insertSource', () => {
  const chapter = parseChapter({ path, content: BASE });

  it('writes an accepted addition where the run had it, and the result is what the run proposed', () => {
    const [, add] = one(BASE, THEIRS, BASE).proposals;
    const next = insertSource(chapter, sectionInChapter(chapter, add.beforeId!)!, add.insert!);
    expect(next).toBe(BASE.replace('## Agents\n', '## Limits <!-- section:id="limits" -->\n\nAt most three at once.\n\n## Agents\n'));
    expect(one(BASE, THEIRS, next).proposals.map((p) => p.kind)).toEqual(['change', 'remove']);
  });

  it('appends at the end with a blank line between, and keeps CRLF files CRLF', () => {
    expect(insertSource(chapter, null, '## Last\n\nEnd.\n\n')).toBe(`${BASE}\n## Last\n\nEnd.\n`);
    const crlf = parseChapter({ path, content: '# A\r\n\r\nText.' });
    expect(insertSource(crlf, null, '## B\n\nMore.')).toBe('# A\r\n\r\nText.\r\n\r\n## B\r\n\r\nMore.\r\n');
  });
});
