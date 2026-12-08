import { describe, expect, it } from 'bun:test';
import { draftSource, firstChapterSource, openSection } from '../../lib/sectionDraft';

describe('openSection', () => {
  it('takes the title from the heading line and the rest as the body', () => {
    const opened = openSection('## Runs\n\nEvery run has a branch.\n\n- one\n- two');
    expect(opened).toEqual({ level: 2, gap: 1, draft: { title: 'Runs', body: 'Every run has a branch.\n\n- one\n- two' } });
  });

  it('opens a section that has no body yet', () => {
    expect(openSection('### New section')).toEqual({ level: 3, gap: 1, draft: { title: 'New section', body: '' } });
  });

  it('remembers how far the body sat from its heading', () => {
    expect(openSection('# Vision\nNo blank line.').gap).toBe(0);
    expect(openSection('# Vision\n\n\nTwo blank lines.').gap).toBe(2);
  });

  it('drops closing hashes from the title, as a heading does', () => {
    expect(openSection('## Runs ##\n\nText.').draft.title).toBe('Runs');
  });
});

describe('draftSource', () => {
  it.each(['## Runs\n\nEvery run has a branch.', '# Vision\nNo blank line.', '# Vision\n\n\nTwo blank lines.', '###### Deep\n\n```\ncode\n```', '### New section'])(
    'writes back exactly what was opened when nothing changed: %j',
    (source) => {
      const opened = openSection(source);
      expect(draftSource(opened, opened.draft)).toBe(source);
    }
  );

  it('keeps the level whatever the author types in the title', () => {
    const opened = openSection('### Runs\n\nText.');
    expect(draftSource(opened, { title: '  Runs and branches ', body: 'Text.' })).toBe('### Runs and branches\n\nText.');
  });

  it('puts a blank line before a body the section did not have', () => {
    const opened = openSection('## New section');
    expect(draftSource(opened, { title: 'Saving a link', body: 'Paste it.' })).toBe('## Saving a link\n\nPaste it.');
  });

  it('keeps a marker typed or pasted into the title out of the heading line', () => {
    const opened = openSection('## Runs\n\nText.');
    expect(draftSource(opened, { title: 'Runs <!-- section:id="hijacked" --> and branches', body: 'Text.' })).toBe('## Runs and branches\n\nText.');
    expect(draftSource(opened, { title: 'Runs <!-- never closed', body: 'Text.' })).toBe('## Runs\n\nText.');
    expect(firstChapterSource({ title: 'Shelf <!-- section:id="x" -->', body: '' })).toBe('# Shelf\n');
  });

  it('writes only the heading when the body is emptied', () => {
    const opened = openSection('## Runs\n\nText.');
    expect(draftSource(opened, { title: 'Runs', body: '  \n\n' })).toBe('## Runs');
  });

  it('trims blank lines around the body and leaves its inside alone', () => {
    const opened = openSection('## Runs\n\nText.');
    expect(draftSource(opened, { title: 'Runs', body: '\n\nFirst.\n\n  indented\n\n' })).toBe('## Runs\n\nFirst.\n\n  indented');
  });
});

describe('firstChapterSource', () => {
  it('starts a chapter with the title as its first heading', () => {
    expect(firstChapterSource({ title: ' Bookmark shelf ', body: '' })).toBe('# Bookmark shelf\n');
  });

  it('sets the body under the heading, ending the file with a newline', () => {
    expect(firstChapterSource({ title: 'Bookmark shelf', body: 'A small web app.\n\n- Save a link\n' })).toBe(
      '# Bookmark shelf\n\nA small web app.\n\n- Save a link\n'
    );
  });
});
