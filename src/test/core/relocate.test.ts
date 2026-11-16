import { describe, expect, it } from 'vitest';
import { Chapter, Placement, Section, parseChapter, relocateSection, relocationPlan } from '../../core';

const parse = (content: string): Chapter => parseChapter({ path: 'doc.md', content });
const find = (c: Chapter, id: string): Section => {
  const s = c.sections.find((x) => x.id === id);
  if (!s) throw new Error(`no section ${id}`);
  return s;
};
/** Each section as `id:level<parent`, in document order. */
const shape = (content: string) => parse(content).sections.map((s) => `${s.id}:${s.level}<${s.parentId ?? ''}`);

/** Moves `id` to `placement` of `target` and returns the new text, failing the test on a refusal. */
function moved(content: string, id: string, target: string, placement: Placement): string {
  const c = parse(content);
  const result = relocateSection(c, find(c, id), find(c, target), placement);
  if ('refused' in result) throw new Error(`refused: ${result.refused}`);
  return result.content;
}

const DOC = [
  '---',
  'title: Doc',
  '---',
  '',
  'Preamble.',
  '',
  '# Alpha <!-- section:id="alpha" status="ready" -->',
  '',
  'Alpha body.',
  '',
  '## Beta',
  '',
  'Beta body.',
  '',
  '```md',
  '# fenced',
  '```',
  '',
  '## Gamma <!-- card:id="gamma" role="task" -->',
  '',
  'Gamma body.',
  '',
  '# Delta',
  '',
  'Delta body.',
  '',
].join('\n');

describe('relocateSection', () => {
  it('puts a section in front of another, after the preamble', () => {
    const out = moved(DOC, 'delta', 'alpha', 'before');
    expect(shape(out)).toEqual(['delta:1<', 'alpha:1<', 'beta:2<alpha', 'gamma:2<alpha']);
    expect(out.startsWith('---\ntitle: Doc\n---\n\nPreamble.\n\n# Delta\n\nDelta body.\n\n# Alpha')).toBe(true);
    expect(out.endsWith('Gamma body.\n')).toBe(true);
  });

  it('puts a section after another and its subsections, taking its own subsections along', () => {
    const out = moved(DOC, 'alpha', 'delta', 'after');
    expect(shape(out)).toEqual(['delta:1<', 'alpha:1<', 'beta:2<alpha', 'gamma:2<alpha']);
    expect(out).toContain('Delta body.\n\n# Alpha');
  });

  it('makes a section the last subsection of another, one level deeper', () => {
    const out = moved(DOC, 'delta', 'alpha', 'child');
    expect(shape(out)).toEqual(['alpha:1<', 'beta:2<alpha', 'gamma:2<alpha', 'delta:2<alpha']);
    expect(out).toContain('Gamma body.\n\n## Delta\n\nDelta body.\n');
  });

  it('moves a whole subtree deeper, keeping its shape', () => {
    const out = moved(DOC, 'alpha', 'delta', 'child');
    expect(shape(out)).toEqual(['delta:1<', 'alpha:2<delta', 'beta:3<alpha', 'gamma:3<alpha']);
  });

  it('promotes in place when a section is put after its parent', () => {
    const out = moved(DOC, 'gamma', 'alpha', 'after');
    expect(shape(out)).toEqual(['alpha:1<', 'beta:2<alpha', 'gamma:1<', 'delta:1<']);
    expect(out).toContain('# Gamma <!-- card:id="gamma" role="task" -->\n\nGamma body.\n\n# Delta');
  });

  it('demotes in place when a section becomes a subsection of the one before it', () => {
    const out = moved(DOC, 'gamma', 'beta', 'child');
    expect(shape(out)).toEqual(['alpha:1<', 'beta:2<alpha', 'gamma:3<beta', 'delta:1<']);
  });

  it('moves lines verbatim: markers, status and a heading inside a code fence are untouched', () => {
    const out = moved(DOC, 'beta', 'delta', 'child');
    expect(out).toContain('# Alpha <!-- section:id="alpha" status="ready" -->');
    expect(out).toContain('## Beta\n\nBeta body.\n\n```md\n# fenced\n```\n');
    expect(shape(out)).toEqual(['alpha:1<', 'gamma:2<alpha', 'delta:1<', 'beta:2<delta']);
  });

  it('returns to the exact original text when moved back', () => {
    const there = moved(DOC, 'delta', 'alpha', 'before');
    expect(moved(there, 'delta', 'alpha', 'after')).toBe(DOC);
    // After Gamma is beside Gamma, one level deeper than it was.
    expect(shape(moved(there, 'delta', 'gamma', 'after'))).toEqual(['alpha:1<', 'beta:2<alpha', 'gamma:2<alpha', 'delta:2<alpha']);
    const deeper = moved(DOC, 'gamma', 'beta', 'child');
    expect(moved(deeper, 'gamma', 'beta', 'after')).toBe(DOC);
  });

  it('keeps sections apart and the file ending when the last section moves or is moved past', () => {
    expect(moved('# A\na\n# B\nb', 'b', 'a', 'before')).toBe('# B\nb\n\n# A\na');
    expect(moved('# A\na\n\n# B\nb\n', 'a', 'b', 'after')).toBe('# B\nb\n\n# A\na\n');
  });

  it('keeps Windows line endings', () => {
    const crlf = DOC.replace(/\n/g, '\r\n');
    const out = moved(crlf, 'delta', 'alpha', 'child');
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
    expect(shape(out)).toEqual(['alpha:1<', 'beta:2<alpha', 'gamma:2<alpha', 'delta:2<alpha']);
  });

  it('reports the line the moved heading is on', () => {
    const c = parse(DOC);
    const result = relocateSection(c, find(c, 'delta'), find(c, 'beta'), 'before');
    if ('refused' in result) throw new Error(result.refused);
    expect(result.content.split('\n')[result.headingLine]).toBe('## Delta');
  });
});

describe('relocationPlan', () => {
  const c = parse(DOC);

  it('says the level and the parent a section would take', () => {
    expect(relocationPlan(c, find(c, 'delta'), find(c, 'beta'), 'child')).toEqual({ level: 3, delta: 2, parentId: 'beta' });
    expect(relocationPlan(c, find(c, 'gamma'), find(c, 'delta'), 'before')).toEqual({ level: 1, delta: -1, parentId: null });
  });

  it('agrees with what relocateSection does', () => {
    const cases: Array<[string, string, Placement]> = [
      ['delta', 'alpha', 'before'],
      ['delta', 'gamma', 'child'],
      ['beta', 'delta', 'after'],
      ['gamma', 'alpha', 'after'],
    ];
    for (const [id, target, placement] of cases) {
      const plan = relocationPlan(c, find(c, id), find(c, target), placement);
      const result = relocateSection(c, find(c, id), find(c, target), placement);
      if ('refused' in plan || 'refused' in result) throw new Error(`${id} ${placement} ${target} refused`);
      const landed = parse(result.content).sections.find((s) => s.headingLine === result.headingLine)!;
      expect([landed.level, landed.parentId]).toEqual([plan.level, plan.parentId]);
    }
  });

  it('refuses to put a section inside itself or its subsections', () => {
    expect(relocationPlan(c, find(c, 'alpha'), find(c, 'beta'), 'before')).toEqual({ refused: 'into-itself' });
    expect(relocationPlan(c, find(c, 'alpha'), find(c, 'gamma'), 'child')).toEqual({ refused: 'into-itself' });
    expect(relocationPlan(c, find(c, 'alpha'), find(c, 'alpha'), 'child')).toEqual({ refused: 'into-itself' });
  });

  it('refuses a move that leaves everything where it was', () => {
    expect(relocationPlan(c, find(c, 'beta'), find(c, 'beta'), 'after')).toEqual({ refused: 'same-place' });
    expect(relocationPlan(c, find(c, 'beta'), find(c, 'gamma'), 'before')).toEqual({ refused: 'same-place' });
    expect(relocationPlan(c, find(c, 'gamma'), find(c, 'beta'), 'after')).toEqual({ refused: 'same-place' });
    expect(relocationPlan(c, find(c, 'gamma'), find(c, 'alpha'), 'child')).toEqual({ refused: 'same-place' });
  });

  it('refuses a move that would take any heading of the subtree past level 6', () => {
    const deep = parse('# A\n\n## B\n\n### C\n\n#### D\n\n##### E\n\n# F\n\n## G\n');
    expect(relocationPlan(deep, find(deep, 'f'), find(deep, 'e'), 'child')).toEqual({ refused: 'too-deep' });
    expect(relocationPlan(deep, find(deep, 'f'), find(deep, 'd'), 'child')).toEqual({ level: 5, delta: 4, parentId: 'd' });
  });
});
