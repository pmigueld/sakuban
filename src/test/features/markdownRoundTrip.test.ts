import { describe, it, expect } from 'vitest';
import { markdownToTree, parseSpecMarkdown, treeToMarkdown } from '../../lib/markdownEngine';
import { compileCardContextSlice } from '../../lib/contextCompiler';
import { getSampleDocument } from '../../lib/sampleDocument';
import { CardNode, DocumentState } from '../../types';

const card = (id: string, parentId: string | null, extra: Partial<CardNode> = {}): CardNode => ({
  id,
  title: id,
  body: '',
  status: 'draft',
  parentId,
  order: 0,
  links: [],
  ...extra,
});

const doc = (cards: CardNode[], extra: Partial<DocumentState> = {}): DocumentState => ({
  title: 'Spec',
  mode: 'plain',
  cards: Object.fromEntries(cards.map((c) => [c.id, c])),
  ...extra,
});

const roundTrip = (d: DocumentState) => markdownToTree(treeToMarkdown(d));

describe('Markdown round-trip fidelity', () => {
  it('does not turn headings inside fenced code blocks into cards', () => {
    const parsed = markdownToTree('# Setup\n```bash\n# install deps\nnpm i\n```\n~~~\n## also code\n~~~\n');
    expect(Object.keys(parsed.cards)).toEqual(['setup']);
    expect(parsed.cards.setup.body).toContain('# install deps');
    expect(parsed.cards.setup.body).toContain('## also code');
  });

  it('preserves trees deeper than six heading levels', () => {
    const cards: CardNode[] = [];
    let parent: string | null = null;
    for (let i = 1; i <= 9; i++) {
      cards.push(card(`d${i}`, parent));
      parent = `d${i}`;
    }
    cards.push(card('d7-sibling', 'd6', { order: 1 }));
    const back = roundTrip(doc(cards));
    for (let i = 2; i <= 9; i++) expect(back.cards[`d${i}`].parentId).toBe(`d${i - 1}`);
    expect(back.cards['d7-sibling'].parentId).toBe('d6');
    expect(back.cards['d7-sibling'].order).toBe(1);
  });

  it('keeps heading-like lines inside a card body as body text', () => {
    const original = doc([card('a', null, { body: 'intro\n## Notes\nmore\n\\# literal' }), card('b', null, { order: 1 })]);
    const back = roundTrip(original);
    expect(Object.keys(back.cards).sort()).toEqual(['a', 'b']);
    expect(back.cards.a.body).toBe('intro\n## Notes\nmore\n\\# literal');
  });

  it('closes an unterminated code fence so following cards survive', () => {
    const back = roundTrip(doc([card('a', null, { body: '```js\nconst x = 1;' }), card('b', null, { order: 1 })]));
    expect(back.cards.b).toBeDefined();
    expect(back.cards.a.body.startsWith('```js\nconst x = 1;')).toBe(true);
  });

  it('renames duplicate explicit ids instead of silently dropping a card', () => {
    const result = parseSpecMarkdown('# A <!-- card:id="x" -->\nfirst\n# B <!-- card:id="x" -->\nsecond');
    const titles = Object.values(result.doc.cards).map((c) => [c.id, c.title]);
    expect(titles).toEqual([
      ['x', 'A'],
      ['x-1', 'B'],
    ]);
    expect(result.warnings[0].message).toMatch(/Duplicate card id "x"/);
  });

  it('never lets an auto-generated slug steal an explicit id declared later', () => {
    const parsed = markdownToTree('# Auth\nauto\n# Real <!-- card:id="auth" -->\nexplicit');
    expect(parsed.cards.auth.title).toBe('Real');
    expect(parsed.cards['auth-1'].title).toBe('Auth');
  });

  it('round-trips the document preamble, quotes in the title and extra frontmatter', () => {
    const original = doc([card('a', null)], {
      title: 'Say "hi" \\ there',
      preamble: 'Shared brief for every agent.',
      frontmatterExtra: ['owner: platform-team'],
    });
    const back = roundTrip(original);
    expect(back.title).toBe('Say "hi" \\ there');
    expect(back.preamble).toBe('Shared brief for every agent.');
    expect(back.frontmatterExtra).toEqual(['owner: platform-team']);
  });

  it('round-trips collaboration metadata, acceptance, outcome and log', () => {
    const original = doc([
      card('dep', null, { status: 'done' }),
      card('task', null, {
        order: 1,
        status: 'in-progress',
        role: 'task',
        rev: 4,
        updatedAt: '2026-11-04T10:00:00.000Z',
        owner: 'claude "one"',
        claimExpiresAt: '2026-11-04T10:30:00.000Z',
        dependsOn: ['dep'],
        body: 'Do the thing.',
        acceptance: '- [ ] tests pass\n## not a card',
        outcome: 'Shipped -->  safely',
        log: [
          { at: '2026-11-04T09:00:00.000Z', actor: 'human', action: 'created' },
          { at: '2026-11-04T10:00:00.000Z', actor: 'claude', action: 'noted', note: 'tricky --> case' },
        ],
      }),
    ]);
    const md = treeToMarkdown(original);
    const back = markdownToTree(md);
    const { links: _l, ...expected } = original.cards.task;
    expect(back.cards.task).toMatchObject(expected);
    expect(Object.keys(back.cards)).toHaveLength(2);
    // Serializing again is stable
    expect(treeToMarkdown(back)).toBe(md);
  });

  it('is stable for the bundled sample document', () => {
    const sample = getSampleDocument();
    const md = treeToMarkdown(sample);
    expect(treeToMarkdown(markdownToTree(md))).toBe(md);
  });

  it('accepts metadata attributes in any order and legacy metadata below the heading', () => {
    const parsed = markdownToTree(
      '# One <!-- card:role="task" status="ready" id="one" -->\n# Two\n<!-- card:id="two" status="done" -->\nbody'
    );
    expect(parsed.cards.one).toMatchObject({ status: 'ready', role: 'task' });
    expect(parsed.cards.two).toMatchObject({ status: 'done', body: 'body' });
  });
});

describe('Context slice XML safety', () => {
  it('cannot be broken out of by "]]>" in a card body', () => {
    const slice = compileCardContextSlice('a', { a: card('a', null, { body: 'x ]]> <evil/>' }) })!;
    expect(slice.xmlSlice).toContain('<![CDATA[x ]]]]><![CDATA[> <evil/>]]>');
    const parsed = new DOMParser().parseFromString(slice.xmlSlice, 'application/xml');
    expect(parsed.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(parsed.getElementsByTagName('evil')).toHaveLength(0);
    expect(parsed.querySelector('target_card > body')?.textContent).toBe('x ]]> <evil/>');
  });
});
