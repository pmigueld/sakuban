// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SpecFileData,
  buildWorkspace,
  comparePaths,
  computeBacklinks,
  getAncestors,
  getDescendants,
  getSiblings,
  renamedChapterName,
  hashText,
  navigate,
  resolveChapter,
  resolveLink,
  resolveStoredRef,
  splitRef,
} from '../../core';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const FILES = [
  file('10-server.md', '# Server\n\nSee [[execution#runs]].\n\n## API\n\nRoutes.'),
  file('02-execution.md', '# Execution\n\n## Runs\n\nUses [[#usage]] and [[10-server#api|the API]].\n\n### Detail\n\n## Usage\n\nTokens.'),
  file('backend/01-notes.md', '# Notes\n\n## API\n\nAmbiguous id. Broken: [[#nowhere]] [[missing#x]].'),
];

describe('ordering', () => {
  it('sorts paths naturally and by folder', () => {
    const paths = ['10-b.md', '2-a.md', 'part/1.md', '1-z.md', 'Part/0.md'];
    expect([...paths].sort(comparePaths)).toEqual(['1-z.md', '2-a.md', '10-b.md', 'Part/0.md', 'part/1.md']);
  });

  it('orders chapters and flattens sections in reading order', () => {
    const ws = buildWorkspace(FILES);
    expect(ws.chapters.map((c) => c.key)).toEqual(['02-execution', '10-server', 'backend/01-notes']);
    expect(ws.sections.map((s) => s.ref)).toEqual([
      '02-execution#execution',
      '02-execution#runs',
      '02-execution#detail',
      '02-execution#usage',
      '10-server#server',
      '10-server#api',
      'backend/01-notes#notes',
      'backend/01-notes#api',
    ]);
  });
});

describe('link resolution', () => {
  const ws = buildWorkspace(FILES);

  it('finds chapters by key, file name, and name without numeric prefix', () => {
    expect(resolveChapter(ws, '02-execution')?.key).toBe('02-execution');
    expect(resolveChapter(ws, 'execution')?.key).toBe('02-execution');
    expect(resolveChapter(ws, 'Execution.md')?.key).toBe('02-execution');
    expect(resolveChapter(ws, '01-notes')?.key).toBe('backend/01-notes');
    expect(resolveChapter(ws, 'backend/01-notes')?.key).toBe('backend/01-notes');
    expect(resolveChapter(ws, 'nope')).toBeNull();
  });

  it('resolves same-chapter, cross-chapter and chapter links', () => {
    expect(resolveLink(ws, '02-execution', { chapter: null, sectionId: 'usage', label: null })).toMatchObject({
      kind: 'section',
      ref: '02-execution#usage',
    });
    expect(resolveLink(ws, '10-server', { chapter: 'execution', sectionId: 'runs', label: null })).toMatchObject({
      kind: 'section',
      ref: '02-execution#runs',
    });
    expect(resolveLink(ws, '10-server', { chapter: 'execution', sectionId: null, label: null })).toEqual({
      kind: 'chapter',
      chapterKey: '02-execution',
    });
  });

  it('falls back to a unique id elsewhere, and reports an ambiguous one instead of guessing', () => {
    expect(resolveLink(ws, '10-server', { chapter: null, sectionId: 'usage', label: null })).toMatchObject({
      ref: '02-execution#usage',
    });
    expect(resolveLink(ws, '02-execution', { chapter: null, sectionId: 'api', label: null })).toEqual({
      kind: 'ambiguous',
      candidates: ['10-server#api', 'backend/01-notes#api'],
    });
  });

  it('resolves a fragment by heading text when no id matches', () => {
    const titled = buildWorkspace([file('a.md', '# Top\n\n## Run lifecycle <!-- section:id="lifecycle" -->\n\n## Twice\n\n## Twice')]);
    expect(resolveLink(titled, 'a', { chapter: 'a', sectionId: 'Run Lifecycle', label: null })).toMatchObject({ ref: 'a#lifecycle' });
    expect(resolveLink(titled, 'a', { chapter: null, sectionId: 'Run lifecycle', label: null })).toMatchObject({ ref: 'a#lifecycle' });
    // The id wins over a title that happens to slug the same way.
    expect(resolveLink(titled, 'a', { chapter: null, sectionId: 'twice', label: null })).toMatchObject({ ref: 'a#twice' });
  });

  it('finds where a stored ref went after its chapter was renamed', () => {
    const moved = buildWorkspace([file('05-renamed.md', '# Top <!-- section:id="top" -->\n\n## Plain'), file('06-other.md', '# Other')]);
    expect(resolveStoredRef(moved, '05-renamed#top')?.ref).toBe('05-renamed#top');
    expect(resolveStoredRef(moved, '04-old-name#top')?.ref).toBe('05-renamed#top');
    // A derived id is not an identity, so it is never used to re-find a section.
    expect(resolveStoredRef(moved, '04-old-name#plain')).toBeNull();
    expect(resolveStoredRef(moved, '04-old-name#gone')).toBeNull();
  });

  it('reports broken links', () => {
    expect(resolveLink(ws, '10-server', { chapter: null, sectionId: 'nowhere', label: null })).toEqual({ kind: 'broken' });
    expect(resolveLink(ws, '10-server', { chapter: 'missing', sectionId: 'x', label: null })).toEqual({ kind: 'broken' });
    expect(resolveLink(ws, '10-server', { chapter: 'execution', sectionId: 'zzz', label: null })).toEqual({ kind: 'broken' });
  });

  it('computes backlinks', () => {
    const backlinks = computeBacklinks(ws);
    expect(backlinks.get('02-execution#runs')).toEqual(['10-server#server']);
    expect(backlinks.get('10-server#api')).toEqual(['02-execution#runs']);
    expect(backlinks.get('02-execution#usage')).toEqual(['02-execution#runs']);
    expect(backlinks.has('backend/01-notes#api')).toBe(false);
  });
});

describe('tree helpers and navigation', () => {
  const ws = buildWorkspace(FILES);
  const detail = ws.sectionByRef.get('02-execution#detail')!;
  const runs = ws.sectionByRef.get('02-execution#runs')!;
  const execution = ws.sectionByRef.get('02-execution#execution')!;

  it('walks ancestors, descendants and siblings', () => {
    expect(getAncestors(ws, detail).map((s) => s.id)).toEqual(['execution', 'runs']);
    expect(getDescendants(ws, execution).map((s) => s.id)).toEqual(['runs', 'detail', 'usage']);
    expect(getSiblings(ws, runs).map((s) => s.id)).toEqual(['runs', 'usage']);
  });

  it('navigates across chapter boundaries', () => {
    expect(navigate(ws, null, 'next')).toBe('02-execution#execution');
    expect(navigate(ws, '02-execution#usage', 'next')).toBe('10-server#server');
    expect(navigate(ws, '10-server#server', 'prev')).toBe('02-execution#usage');
    expect(navigate(ws, '02-execution#execution', 'prev')).toBeNull();
    expect(navigate(ws, '02-execution#detail', 'parent')).toBe('02-execution#runs');
    expect(navigate(ws, '02-execution#runs', 'child')).toBe('02-execution#detail');
    expect(navigate(ws, '02-execution#usage', 'child')).toBeNull();
    expect(navigate(ws, 'gone#gone', 'next')).toBe('02-execution#execution');
  });

  it('splits refs', () => {
    expect(splitRef('backend/01-notes#api')).toEqual({ chapterKey: 'backend/01-notes', sectionId: 'api' });
    expect(splitRef('10-server')).toEqual({ chapterKey: '10-server', sectionId: null });
  });
});

describe("Sakuban's own specification", () => {
  const dir = join(process.cwd(), 'spec');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => file(name, readFileSync(join(dir, name), 'utf8')));
  const ws = buildWorkspace(files);

  it('has no broken or ambiguous links', () => {
    const broken: string[] = [];
    for (const section of ws.sections) {
      for (const link of section.links) {
        const kind = resolveLink(ws, section.chapterKey, link).kind;
        if (kind === 'broken' || kind === 'ambiguous') {
          broken.push(`${section.ref} -> ${link.chapter ?? ''}#${link.sectionId ?? ''}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it('has an explicit, unique id on every section', () => {
    expect(ws.sections.length).toBeGreaterThan(40);
    expect(ws.sections.filter((s) => !s.hasMarker).map((s) => s.ref)).toEqual([]);
    expect(new Set(ws.sections.map((s) => s.ref)).size).toBe(ws.sections.length);
  });
});

describe('renamedChapterName', () => {
  const keys = ['00-vision', '03-execution', 'part/04-interface'];

  it('keeps the way the author named the chapter', () => {
    expect(renamedChapterName(keys, '03-execution', '03-execution', '03-running')).toBe('03-running');
    expect(renamedChapterName(keys, 'execution', '03-execution', '03-running')).toBe('running');
    expect(renamedChapterName(keys, ' Execution.md ', '03-execution', '03-running')).toBe(' running.md ');
    expect(renamedChapterName(keys, '04-interface', 'part/04-interface', 'part/05-screens')).toBe('05-screens');
    expect(renamedChapterName(keys, 'part/04-interface', 'part/04-interface', '04-interface')).toBe('04-interface');
  });

  it('leaves names of other chapters alone', () => {
    expect(renamedChapterName(keys, 'vision', '03-execution', '03-running')).toBeNull();
    expect(renamedChapterName(keys, 'nowhere', '03-execution', '03-running')).toBeNull();
  });

  it('falls back to the full key when the short name would point at another chapter', () => {
    // After the rename two chapters are called "vision"; the short name would find the first one.
    expect(renamedChapterName(keys, 'execution', '03-execution', '09-vision')).toBe('09-vision');
    // A file name that is only a number has no short form.
    expect(renamedChapterName(keys, 'execution', '03-execution', '07')).toBe('07');
  });
});
