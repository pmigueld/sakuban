import { describe, expect, it } from 'vitest';
import { REFUSAL_TEXT, buildWorkspace, hashText, type SpecFileData } from '../../core';
import { placementAt, previewDrop } from '../../lib/drop';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ONE = ['# One', '', 'First.', '', '## Two', '', 'Second.', '', '# Three', '', 'Third.', ''].join('\n');
const OTHER = ['# Other', '', 'Elsewhere.', ''].join('\n');
const DEEP = ['# Top', '', '###### Six', '', '## Inner', '', '### Sub', '', 'Text.', ''].join('\n');

const spec = buildWorkspace([file('01-one.md', ONE), file('02-other.md', OTHER), file('03-deep.md', DEEP)]);

describe('placementAt', () => {
  const wide = { left: 100, top: 50, width: 400, height: 100 };

  it('is a subsection in the right-hand zone, which is capped at 72px on a wide card', () => {
    // 400px wide: 28% would be 112px, so the zone is 72px and starts 72px in from the right.
    expect(placementAt(wide, 100 + 400 - 72, 60)).toBe('child');
    expect(placementAt(wide, 100 + 400 - 72 - 1, 60)).toBe('before');
    expect(placementAt(wide, 100 + 400 - 1, 140)).toBe('child');
  });

  it('takes 28% of a narrow card as the zone', () => {
    const narrow = { left: 0, top: 0, width: 200, height: 100 };
    expect(placementAt(narrow, 200 - 56, 10)).toBe('child');
    expect(placementAt(narrow, 200 - 56 - 1, 10)).toBe('before');
  });

  it('is in front of the card in its top half and after it in its bottom half', () => {
    expect(placementAt(wide, 200, 50)).toBe('before');
    expect(placementAt(wide, 200, 99)).toBe('before');
    expect(placementAt(wide, 200, 100)).toBe('after');
    expect(placementAt(wide, 200, 149)).toBe('after');
  });
});

describe('previewDrop', () => {
  it('plans the level and the parent for each placement', () => {
    expect(previewDrop(spec, '01-one#three', '01-one#one', 'before')).toEqual({
      ok: true,
      fromLevel: 1,
      level: 1,
      parentRef: null,
      text: 'In front of “One”',
    });
    expect(previewDrop(spec, '01-one#three', '01-one#one', 'child')).toEqual({
      ok: true,
      fromLevel: 1,
      level: 2,
      parentRef: '01-one#one',
      text: 'Into “One”',
    });
    expect(previewDrop(spec, '01-one#two', '01-one#three', 'after')).toEqual({
      ok: true,
      fromLevel: 2,
      level: 1,
      parentRef: null,
      text: 'After “Three”',
    });
  });

  it('names the section the moved one would sit beneath when it is not the target', () => {
    expect(previewDrop(spec, '01-one#two', '01-one#three', 'before')).toMatchObject({ ok: true, level: 1, parentRef: null, text: 'In front of “Three”' });
    expect(previewDrop(spec, '01-one#three', '01-one#two', 'after')).toMatchObject({ ok: true, level: 2, parentRef: '01-one#one' });
  });

  it('refuses another chapter with its sentence', () => {
    expect(previewDrop(spec, '01-one#three', '02-other#other', 'after')).toEqual({ ok: false, text: 'Sections move within their own chapter.' });
  });

  it('refuses a section into itself, and a move to the place it already has, with the sentences of the core', () => {
    expect(previewDrop(spec, '01-one#one', '01-one#two', 'child')).toEqual({ ok: false, text: REFUSAL_TEXT['into-itself'] });
    expect(previewDrop(spec, '01-one#one', '01-one#one', 'before')).toEqual({ ok: false, text: REFUSAL_TEXT['same-place'] });
  });

  it('refuses a move that would take a heading past level 6', () => {
    // Inner is level 2 with Sub beneath it; as a subsection of Six (level 6) it would be level 7.
    expect(previewDrop(spec, '03-deep#inner', '03-deep#six', 'child')).toEqual({ ok: false, text: REFUSAL_TEXT['too-deep'] });
  });
});
