import { describe, it, expect } from 'bun:test';
import { parseChapter } from '../../core';
import { LEGACY_HANDLED_KEY, LEGACY_KEY, legacyToMarkdown, parseLegacy, pendingLegacy } from '../../lib/legacy';

const DOC = {
  title: 'My plan',
  mode: 'agentic',
  cards: {
    b: { id: 'b', title: 'Second root', body: '', status: 'draft', parentId: null, order: 1, links: [] },
    a: { id: 'a', title: 'First root', body: 'Intro.\nSee [[#a-child|Child]].', status: 'done', role: 'context', parentId: null, order: 0, links: ['a-child'] },
    'a-child': { id: 'a-child', title: 'Child', body: 'Detail.', status: 'ready', role: 'task', parentId: 'a', order: 0, links: [] },
    lost: { id: 'lost', title: 'Orphan', body: 'Parent is gone.', status: 'blocked', parentId: 'missing', order: 5, links: [] },
  },
};

describe('legacy document import', () => {
  it('writes the cards as one chapter that keeps ids, statuses, roles and links', () => {
    const markdown = legacyToMarkdown(parseLegacy(JSON.stringify(DOC))!);
    expect(markdown).toBe(
      [
        '# My plan',
        '',
        '## First root <!-- card:id="a" status="done" role="context" -->',
        '',
        'Intro.',
        'See [[#a-child|Child]].',
        '',
        '### Child <!-- card:id="a-child" status="ready" role="task" -->',
        '',
        'Detail.',
        '',
        '## Second root <!-- card:id="b" status="draft" -->',
        '',
        '## Orphan <!-- card:id="lost" status="blocked" -->',
        '',
        'Parent is gone.',
        '',
      ].join('\n')
    );
    const chapter = parseChapter({ path: '00-my-plan.md', content: markdown });
    expect(chapter.sections.map((s) => [s.id, s.status, s.parentId])).toEqual([
      ['my-plan', null, null],
      ['a', 'done', 'my-plan'],
      ['a-child', 'ready', 'a'],
      ['b', 'draft', 'my-plan'],
      ['lost', 'blocked', 'my-plan'],
    ]);
    expect(chapter.sections[1].links).toEqual([{ chapter: null, sectionId: 'a-child', label: 'Child' }]);
  });

  it('ignores missing, malformed and empty storage', () => {
    expect(parseLegacy(null)).toBeNull();
    expect(parseLegacy('not json')).toBeNull();
    expect(parseLegacy('{"title":"x","cards":{}}')).toBeNull();
    expect(parseLegacy('{"title":"x","cards":{"a":{"id":1}}}')).toBeNull();
  });

  it('offers the document once, until it is imported or dismissed', () => {
    const store = new Map<string, string>([[LEGACY_KEY, JSON.stringify(DOC)]]);
    const storage = { getItem: (key: string) => store.get(key) ?? null };
    expect(pendingLegacy(storage)?.title).toBe('My plan');
    store.set(LEGACY_HANDLED_KEY, 'yes');
    expect(pendingLegacy(storage)).toBeNull();
  });
});
