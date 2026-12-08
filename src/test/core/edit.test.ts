import { describe, it, expect } from 'bun:test';
import {
  Chapter,
  Section,
  deleteSection,
  ensureSectionMarker,
  insertSection,
  moveSection,
  parseChapter,
  replaceSectionSource,
  rewriteLinkChapters,
  sectionSource,
  setSectionStatus,
  shiftSectionLevel,
  structuralDamage,
} from '../../core';

const parse = (content: string): Chapter => parseChapter({ path: 'doc.md', content });
const find = (c: Chapter, id: string): Section => {
  const s = c.sections.find((x) => x.id === id);
  if (!s) throw new Error(`no section ${id}`);
  return s;
};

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

describe('sectionSource', () => {
  it('returns the heading without its marker and the own body without trailing blanks', () => {
    const c = parse(DOC);
    expect(sectionSource(c, find(c, 'alpha'))).toBe('# Alpha\n\nAlpha body.');
    expect(sectionSource(c, find(c, 'beta'))).toBe('## Beta\n\nBeta body.\n\n```md\n# fenced\n```');
  });
});

describe('replaceSectionSource', () => {
  it('still rejects swallowing a second placeholder into the first one', () => {
    const before = parse('# New section\n# New section');
    const out = replaceSectionSource(before, before.sections[0], '# New section\n\n```');
    expect(structuralDamage(before, parse(out), before.sections[0].id)).toEqual(['New section']);
  });

  it('is a no-op when the source is unchanged', () => {
    const c = parse(DOC);
    for (const s of c.sections) {
      expect(replaceSectionSource(c, s, sectionSource(c, s))).toBe(DOC);
    }
  });

  it('changes only the edited section and keeps its marker', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'alpha'), '# Alpha\n\nRewritten.\nTwo lines.');
    expect(out).toBe(DOC.replace('Alpha body.', 'Rewritten.\nTwo lines.'));
    expect(out).toContain('# Alpha <!-- section:id="alpha" status="ready" -->');
  });

  it('takes the first real title as the id unless the placeholder already has a marker', () => {
    const chapter = parse('# New section');
    const saved = replaceSectionSource(chapter, chapter.sections[0], '# Saving a link');
    expect(parse(saved).sections[0].id).toBe('saving-a-link');
    const marked = parse('# New section <!-- section:id="keep" -->');
    expect(parse(replaceSectionSource(marked, marked.sections[0], '# Saving a link')).sections[0].id).toBe('keep');
  });

  it('names a placeholder without taking an existing section’s id', () => {
    const chapter = parse('# New section\n# Saving a link');
    const saved = replaceSectionSource(chapter, chapter.sections[0], '# Saving a link');
    expect(parse(saved).sections.map((s) => s.id)).toEqual(['saving-a-link-2', 'saving-a-link']);
  });

  it('keeps the old id with a new marker when an unmarked section is renamed', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'beta'), '## Beta renamed\n\nBeta body.');
    const reparsed = parse(out);
    const renamed = find(reparsed, 'beta');
    expect(renamed.title).toBe('Beta renamed');
    expect(renamed.hasMarker).toBe(true);
    expect(out).toContain('## Beta renamed <!-- section:id="beta" -->');
  });

  it('does not add a marker when only the body of an unmarked section changes', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'delta'), '# Delta\n\nNew.');
    expect(out).not.toContain('id="delta"');
    expect(out.endsWith('# Delta\n\nNew.\n')).toBe(true);
  });

  it('keeps a legacy marker verbatim across a rename', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'gamma'), '## Gamma two\n\nGamma body.');
    expect(out).toContain('## Gamma two <!-- card:id="gamma" role="task" -->');
  });

  it('respects a marker the author typed', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'beta'), '## Beta <!-- section:id="b2" -->\n\nx');
    expect(parse(out).sections.map((s) => s.id)).toContain('b2');
    expect(out.match(/section:id="b2"/g)).toHaveLength(1);
  });

  it('lets new headings typed in the editor become sections', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'delta'), '# Delta\n\nBody.\n\n## Epsilon\n\nNew child.');
    expect(parse(out).sections.map((s) => s.id)).toEqual(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
  });

  it('removes the section when the source is emptied, leaving subsections in place', () => {
    const c = parse(DOC);
    const out = replaceSectionSource(c, find(c, 'alpha'), '   \n');
    expect(parse(out).sections.map((s) => s.id)).toEqual(['beta', 'gamma', 'delta']);
  });

  it('preserves CRLF line endings', () => {
    const crlf = '# A\r\n\r\nbody\r\n\r\n## B\r\n\r\nmore\r\n';
    const c = parse(crlf);
    const out = replaceSectionSource(c, find(c, 'a'), '# A\n\none\ntwo');
    expect(out).toBe('# A\r\n\r\none\r\ntwo\r\n\r\n## B\r\n\r\nmore\r\n');
  });

  it('preserves a file that does not end with a newline', () => {
    const c = parse('# A\n\nbody');
    expect(replaceSectionSource(c, find(c, 'a'), '# A\n\nchanged')).toBe('# A\n\nchanged');
  });
});

describe('setSectionStatus and ensureSectionMarker', () => {
  it('writes a marker on an unmarked heading', () => {
    const c = parse(DOC);
    const out = setSectionStatus(c, find(c, 'beta'), 'in-progress');
    expect(out).toBe(DOC.replace('## Beta', '## Beta <!-- section:id="beta" status="in-progress" -->'));
  });

  it('updates an existing marker in place, keeping prefix and extra attributes', () => {
    const c = parse(DOC);
    const out = setSectionStatus(c, find(c, 'gamma'), 'done');
    expect(out).toContain('## Gamma <!-- card:id="gamma" status="done" role="task" -->');
  });

  it('replaces an unrecognised status rather than writing two', () => {
    const c = parse('## A <!-- section:id="a" status="shipped" owner="me" -->');
    expect(setSectionStatus(c, find(c, 'a'), 'done')).toBe('## A <!-- section:id="a" status="done" owner="me" -->');
  });

  it('clears a status but keeps the id', () => {
    const c = parse(DOC);
    const out = setSectionStatus(c, find(c, 'alpha'), null);
    expect(out).toContain('# Alpha <!-- section:id="alpha" -->');
    expect(find(parse(out), 'alpha').status).toBeNull();
  });

  it('is a no-op when nothing would change', () => {
    const c = parse(DOC);
    expect(setSectionStatus(c, find(c, 'alpha'), 'ready')).toBe(DOC);
    expect(setSectionStatus(c, find(c, 'beta'), null)).toBe(DOC);
    expect(ensureSectionMarker(c, find(c, 'alpha'))).toBe(DOC);
  });

  it('stamps an id-only marker', () => {
    const c = parse(DOC);
    expect(ensureSectionMarker(c, find(c, 'delta'))).toContain('# Delta <!-- section:id="delta" -->');
  });
});

describe('insertSection', () => {
  it('inserts a sibling after the whole subtree of the anchor', () => {
    const c = parse(DOC);
    const { content, headingLine } = insertSection(c, { after: find(c, 'alpha'), title: 'Inserted' });
    const reparsed = parse(content);
    expect(reparsed.sections.map((s) => s.id)).toEqual(['alpha', 'beta', 'gamma', 'inserted', 'delta']);
    expect(find(reparsed, 'inserted').level).toBe(1);
    expect(find(reparsed, 'inserted').headingLine).toBe(headingLine);
    expect(content).toContain('Gamma body.\n\n# Inserted\n\n# Delta');
  });

  it('inserts a subsection as the last child', () => {
    const c = parse(DOC);
    const { content } = insertSection(c, { after: find(c, 'alpha'), asChild: true, title: 'Child' });
    const reparsed = parse(content);
    expect(find(reparsed, 'child').parentId).toBe('alpha');
    expect(find(reparsed, 'alpha').childIds).toEqual(['beta', 'gamma', 'child']);
  });

  it('appends to the end of a chapter, with or without a trailing newline', () => {
    const a = insertSection(parse('# A\n\nbody'), { after: null, title: 'B', level: 2 });
    expect(a.content).toBe('# A\n\nbody\n\n## B\n');
    const b = insertSection(parse('# A\n\nbody\n'), { after: null, title: 'B', level: 2 });
    expect(b.content).toBe('# A\n\nbody\n\n## B\n');
    expect(b.headingLine).toBe(4);
  });

  it('starts an empty chapter', () => {
    expect(insertSection(parse(''), { after: null, title: 'First' }).content).toBe('# First\n');
  });

  it('refuses a child at level six', () => {
    const c = parse('###### Deep');
    expect(() => insertSection(c, { after: find(c, 'deep'), asChild: true, title: 'Deeper' })).toThrow(/six heading levels/i);
  });
});

describe('deleteSection', () => {
  it('removes the section and its subsections only', () => {
    const c = parse(DOC);
    const out = deleteSection(c, find(c, 'alpha'));
    expect(parse(out).sections.map((s) => s.id)).toEqual(['delta']);
    expect(out.startsWith('---\ntitle: Doc\n---\n\nPreamble.\n\n# Delta')).toBe(true);
  });

  it('removes a leaf', () => {
    const c = parse(DOC);
    expect(parse(deleteSection(c, find(c, 'beta'))).sections.map((s) => s.id)).toEqual(['alpha', 'gamma', 'delta']);
  });
});

describe('moveSection', () => {
  it('swaps a section with its next sibling, subsections included', () => {
    const c = parse(DOC);
    const out = moveSection(c, find(c, 'alpha'), 'down')!;
    expect(parse(out).sections.map((s) => s.id)).toEqual(['delta', 'alpha', 'beta', 'gamma']);
    expect(out.endsWith('Gamma body.\n')).toBe(true);
  });

  it('moving up then down restores the original text', () => {
    const c = parse(DOC);
    const up = moveSection(c, find(c, 'gamma'), 'up')!;
    const again = parse(up);
    expect(again.sections.map((s) => s.id)).toEqual(['alpha', 'gamma', 'beta', 'delta']);
    expect(moveSection(again, find(again, 'gamma'), 'down')).toBe(DOC);
  });

  it('returns null at either end and never crosses a parent', () => {
    const c = parse(DOC);
    expect(moveSection(c, find(c, 'alpha'), 'up')).toBeNull();
    expect(moveSection(c, find(c, 'delta'), 'down')).toBeNull();
    expect(moveSection(c, find(c, 'gamma'), 'down')).toBeNull();
  });

  it('keeps sections separated when the last one has no trailing newline', () => {
    const c = parse('# A\na\n# B\nb');
    const out = moveSection(c, find(c, 'b'), 'up')!;
    expect(out).toBe('# B\nb\n\n# A\na');
  });
});

describe('shiftSectionLevel', () => {
  it('demotes a section with its subsections', () => {
    const c = parse(DOC);
    const out = shiftSectionLevel(c, find(c, 'alpha'), 1)!;
    const reparsed = parse(out);
    expect(reparsed.sections.map((s) => [s.id, s.level])).toEqual([
      ['alpha', 2],
      ['beta', 3],
      ['gamma', 3],
      ['delta', 1],
    ]);
    expect(out).toContain('## Alpha <!-- section:id="alpha" status="ready" -->');
    expect(out).toContain('# fenced');
  });

  it('promotes, and refuses to leave the 1 to 6 range', () => {
    const c = parse(DOC);
    expect(parse(shiftSectionLevel(c, find(c, 'beta'), -1)!).sections.find((s) => s.id === 'beta')?.level).toBe(1);
    expect(shiftSectionLevel(c, find(c, 'alpha'), -1)).toBeNull();
    const deep = parse('##### A\n###### B');
    expect(shiftSectionLevel(deep, find(deep, 'a'), 1)).toBeNull();
  });
});

describe('structuralDamage', () => {
  it('is empty for an ordinary edit, including one that adds subsections', () => {
    const c = parse(DOC);
    const edited = parse(replaceSectionSource(c, find(c, 'beta'), '## Beta\n\nChanged.\n\n### New child\n\nMore.'));
    expect(structuralDamage(c, edited, 'beta')).toEqual([]);
  });

  it('names the sections an unclosed code fence would swallow', () => {
    const c = parse(DOC);
    const edited = parse(replaceSectionSource(c, find(c, 'alpha'), '# Alpha\n\n```\nnever closed'));
    expect(structuralDamage(c, edited, 'alpha')).toEqual(['Beta']);
    const tail = parse(replaceSectionSource(c, find(c, 'gamma'), '## Gamma\n\n~~~\nnever closed'));
    expect(structuralDamage(c, tail, 'gamma')).toEqual(['Delta']);
  });

  it('names the sections an unclosed comment would swallow', () => {
    const c = parse(DOC);
    const edited = parse(replaceSectionSource(c, find(c, 'gamma'), '## Gamma\n\n<!-- todo'));
    expect(structuralDamage(c, edited, 'gamma')).toEqual(['Delta']);
  });
});

describe('byte-order mark', () => {
  it('survives every edit', () => {
    const c = parse('\uFEFF# A\n\nbody\n\n## B\n\nmore\n');
    expect(replaceSectionSource(c, find(c, 'a'), '# A\n\nchanged')).toBe('\uFEFF# A\n\nchanged\n\n## B\n\nmore\n');
    expect(setSectionStatus(c, find(c, 'a'), 'done')).toBe('\uFEFF# A <!-- section:id="a" status="done" -->\n\nbody\n\n## B\n\nmore\n');
    expect(deleteSection(c, find(c, 'b'))).toBe('\uFEFF# A\n\nbody\n\n');
  });
});

describe('rewriteLinkChapters', () => {
  const rename = (name: string) => (name.trim().replace(/\.md$/, '') === 'old' ? name.replace('old', 'new') : null);

  it('rewrites only the chapter part of links that name the chapter', () => {
    const before = [
      '---',
      'parent: "[[old#top]]"',
      '---',
      '',
      '# Title',
      '',
      'See [[old]], [[old#part|the part]], [[ old.md#x ]] and [[other#old]].\r',
      'A local link [[#old]] and a label [[other|old]] stay as they are.',
    ].join('\n');
    const after = rewriteLinkChapters(before, rename);
    expect(after.split('\n')).toEqual([
      '---',
      'parent: "[[new#top]]"',
      '---',
      '',
      '# Title',
      '',
      'See [[new]], [[new#part|the part]], [[ new.md#x ]] and [[other#old]].\r',
      'A local link [[#old]] and a label [[other|old]] stay as they are.',
    ]);
  });

  it('leaves code and comments alone, and returns the same text when nothing names the chapter', () => {
    const text = ['Inline `[[old#a]]` then [[old#b]].', '', '```', '[[old#c]]', '```', '', '<!--', '[[old#d]]', '-->', ''].join('\n');
    expect(rewriteLinkChapters(text, rename)).toBe(text.replace('[[old#b]]', '[[new#b]]'));
    const untouched = 'Nothing here names it: [[other#a]].\n';
    expect(rewriteLinkChapters(untouched, rename)).toBe(untouched);
  });
});

describe('insertSection before a section', () => {
  it('puts the new heading in front, at the same level, and leaves the rest byte for byte', () => {
    const content = ['---', 'title: T', '---', 'Opening text.', '', '# One', '', 'Body.', '', '## Two', '', 'More.', ''].join('\n');
    const chapter = parseChapter({ path: 'a.md', content });
    const two = chapter.sections.find((s) => s.title === 'Two')!;
    const inner = insertSection(chapter, { after: null, before: two });
    expect(inner.content).toBe(content.replace('## Two', '## New section\n\n## Two'));
    expect(inner.content.split('\n')[inner.headingLine]).toBe('## New section');

    const one = chapter.sections.find((s) => s.title === 'One')!;
    const first = insertSection(chapter, { after: null, before: one });
    expect(first.content).toBe(content.replace('# One', '# New section\n\n# One'));
    expect(parseChapter({ path: 'a.md', content: first.content }).preamble).toBe('Opening text.');
  });
});
