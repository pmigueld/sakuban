import { describe, it, expect } from 'bun:test';
import { extractLinks, formatMarker, parseChapter, parseHeadingLine, parseMarker, slugify, titleFromPath } from '../../core';

const chapter = (content: string, path = '03-execution.md') => parseChapter({ path, content });

describe('parseChapter', () => {
  it('builds a section tree from heading levels', () => {
    const c = chapter(['# Execution', 'Intro.', '', '## Runs', 'A run.', '', '### Usage', 'Tokens.', '', '## Agents', 'CLIs.'].join('\n'));
    expect(c.sections.map((s) => [s.id, s.level, s.parentId, s.depth])).toEqual([
      ['execution', 1, null, 0],
      ['runs', 2, 'execution', 1],
      ['usage', 3, 'runs', 2],
      ['agents', 2, 'execution', 1],
    ]);
    expect(c.sections[0].childIds).toEqual(['runs', 'agents']);
    expect(c.sections[1].body).toBe('A run.');
    expect(c.sections[1].ref).toBe('03-execution#runs');
  });

  it('records own and subtree line ranges', () => {
    const c = chapter(['# A', 'a', '## B', 'b', '## C', 'c', '# D', 'd'].join('\n'));
    const [a, b, , d] = c.sections;
    expect([a.headingLine, a.ownEndLine, a.subtreeEndLine]).toEqual([0, 2, 6]);
    expect([b.headingLine, b.ownEndLine, b.subtreeEndLine]).toEqual([2, 4, 4]);
    expect([d.headingLine, d.ownEndLine, d.subtreeEndLine]).toEqual([6, 8, 8]);
  });

  it('ignores headings inside fenced code blocks', () => {
    const c = chapter(['# Real', '```md', '# Not a heading', '```', '~~~~', '## Also not', '~~~', 'still code', '~~~~', '## Second'].join('\n'));
    expect(c.sections.map((s) => s.title)).toEqual(['Real', 'Second']);
    expect(c.sections[0].body).toContain('# Not a heading');
  });

  it('reads id and status from a marker and hides it from the title', () => {
    const c = chapter('## Run lifecycle <!-- section:id="lifecycle" status="ready" -->\nText.');
    const [s] = c.sections;
    expect(s.id).toBe('lifecycle');
    expect(s.title).toBe('Run lifecycle');
    expect(s.status).toBe('ready');
    expect(s.hasMarker).toBe(true);
  });

  it('accepts the legacy card: prefix and keeps unknown attributes', () => {
    const c = chapter('## Slicer <!-- card:id="context-slicer" status="done" role="spec" -->');
    const [s] = c.sections;
    expect(s.id).toBe('context-slicer');
    expect(s.marker).toEqual({ prefix: 'card', id: 'context-slicer', status: 'done', extra: [['role', 'spec']] });
    expect(formatMarker(s.marker!)).toBe('<!-- card:id="context-slicer" status="done" role="spec" -->');
  });

  it('derives ids from titles and resolves duplicates in document order', () => {
    const c = chapter(['# Overview', '## Notes', '## Notes', '## Notes!'].join('\n'));
    expect(c.sections.map((s) => s.id)).toEqual(['overview', 'notes', 'notes-2', 'notes-3']);
    expect(c.sections.every((s) => !s.hasMarker)).toBe(true);
  });

  it('never lets a derived id collide with an explicit one that appears later', () => {
    const c = chapter(['## Notes', '## Other <!-- section:id="notes" -->'].join('\n'));
    expect(c.sections.map((s) => s.id)).toEqual(['notes-2', 'notes']);
  });

  it('treats an unknown status value as an ordinary attribute', () => {
    const c = chapter('## A <!-- section:id="a" status="shipped" -->');
    expect(c.sections[0].status).toBeNull();
    expect(c.sections[0].marker?.extra).toEqual([['status', 'shipped']]);
  });

  it('parses frontmatter, preamble and falls back through title sources', () => {
    const withFm = chapter(['---', 'title: "The Engine"', 'owner: me', '---', '', 'Lead paragraph.', '', '# Heading'].join('\n'));
    expect(withFm.title).toBe('The Engine');
    expect(withFm.frontmatter).toEqual({ title: 'The Engine', owner: 'me' });
    expect(withFm.preamble).toBe('Lead paragraph.');
    expect(withFm.sections[0].headingLine).toBe(7);

    expect(chapter('# From heading\nx').title).toBe('From heading');
    expect(chapter('Just prose.', 'backend/03-run_engine.md').title).toBe('Run engine');
    expect(titleFromPath('10-api.md')).toBe('Api');
  });

  it('does not mistake a thematic break for frontmatter', () => {
    const c = chapter(['# A', '---', 'x', '---', '## B'].join('\n'));
    expect(c.frontmatterEndLine).toBe(0);
    expect(c.sections.map((s) => s.title)).toEqual(['A', 'B']);
  });

  it('handles CRLF files without leaking carriage returns', () => {
    const c = chapter('# A\r\nbody\r\n\r\n## B\r\nmore\r\n');
    expect(c.eol).toBe('\r\n');
    expect(c.sections.map((s) => s.title)).toEqual(['A', 'B']);
    expect(c.sections[0].body).toBe('body');
  });

  it('ignores headings inside a multi-line HTML comment', () => {
    const c = chapter(['# Kept', '<!--', '## Commented out', 'text', '-->', '## After', 'Inline <!-- note --> stays prose.', '## Last'].join('\n'));
    expect(c.sections.map((s) => s.title)).toEqual(['Kept', 'After', 'Last']);
  });

  it('keeps a byte-order mark out of the first heading', () => {
    const c = chapter('\uFEFF# Title\n\nBody.');
    expect(c.bomLength).toBe(1);
    expect(c.sections.map((s) => s.title)).toEqual(['Title']);
    const fm = chapter('\uFEFF---\ntitle: T\n---\n# H');
    expect(fm.title).toBe('T');
  });

  it('reads pinning and a parent from frontmatter and markers', () => {
    const c = chapter(['---', 'context: always', 'parent: "[[03-execution#runs]]"', '---', '# A <!-- section:id="a" context="always" -->', '## B'].join('\n'));
    expect(c.pinned).toBe(true);
    expect(c.parent).toEqual({ chapter: '03-execution', sectionId: 'runs', label: null });
    expect(c.sections.map((s) => s.pinned)).toEqual([true, false]);
    expect(chapter('# A').pinned).toBe(false);
    expect(chapter('# A').parent).toBeNull();
  });

  it('parses an empty file and a file with no headings', () => {
    expect(chapter('').sections).toEqual([]);
    const prose = chapter('one\ntwo');
    expect(prose.sections).toEqual([]);
    expect(prose.preamble).toBe('one\ntwo');
  });
});

describe('heading and marker helpers', () => {
  it('parses closing hashes and empty headings', () => {
    expect(parseHeadingLine('## Title ##')).toEqual({ level: 2, title: 'Title', marker: null });
    expect(parseHeadingLine('#')).toEqual({ level: 1, title: '', marker: null });
    expect(parseHeadingLine('#hashtag')).toBeNull();
    expect(parseHeadingLine('    # indented code')).toBeNull();
    expect(parseHeadingLine('####### seven')).toBeNull();
  });

  it('locates a marker inside a line', () => {
    const found = parseMarker('Title <!-- section:id="x" -->');
    expect(found?.marker.id).toBe('x');
    expect(found?.index).toBe(6);
    expect(parseMarker('Title <!-- a comment -->')).toBeNull();
  });

  it('slugifies titles', () => {
    expect(slugify('Run lifecycle!')).toBe('run-lifecycle');
    expect(slugify('  2.1  Deterministic `Context` Slicer ')).toBe('21-deterministic-context-slicer');
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu');
    expect(slugify('策盤')).toBe('策盤');
    expect(slugify('!!!')).toBe('section');
  });
});

describe('extractLinks', () => {
  it('reads every wikilink form', () => {
    expect(extractLinks('See [[#lifecycle]], [[03-execution#runs|Runs]] and [[05-server]].')).toEqual([
      { chapter: null, sectionId: 'lifecycle', label: null },
      { chapter: '03-execution', sectionId: 'runs', label: 'Runs' },
      { chapter: '05-server', sectionId: null, label: null },
    ]);
  });

  it('accepts the escaped pipe used inside tables', () => {
    expect(extractLinks('| [[a#b\\|label]] |')).toEqual([{ chapter: 'a', sectionId: 'b', label: 'label' }]);
  });

  it('ignores links in inline and fenced code, and drops duplicates', () => {
    const text = ['Real [[#one]] and `[[#two]]`.', '```', '[[#three]]', '```', 'Again [[#one|other label]].'].join('\n');
    expect(extractLinks(text).map((l) => l.sectionId)).toEqual(['one']);
  });

  it('ignores empty brackets', () => {
    expect(extractLinks('[[]] and [[ ]]')).toEqual([]);
  });
});
