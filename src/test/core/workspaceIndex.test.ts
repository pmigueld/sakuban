import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  buildWorkspace,
  computeBacklinks,
  hashText,
  getLineage,
  resolveChapterKey,
  resolveLink,
  sectionInChapter,
  slugify,
} from '../../core';
import type { Chapter, LinkTarget, ResolvedLink, Section, SpecFileData } from '../../core';
import type { SpecWorkspace } from '../../core/workspace';

function referenceSection(section: Section): ResolvedLink {
  return { kind: 'section', ref: section.ref, chapterKey: section.chapterKey, sectionId: section.id };
}

function referencePick(matches: Section[]): ResolvedLink | undefined {
  if (matches.length === 1) return referenceSection(matches[0]);
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches.map((s) => s.ref) };
  return undefined;
}

function referenceFragment(chapter: Chapter, fragment: string): ResolvedLink | undefined {
  const byId = sectionInChapter(chapter, fragment);
  if (byId) return referenceSection(byId);
  const slug = slugify(fragment);
  return referencePick(chapter.sections.filter((s) => slugify(s.title) === slug));
}

function referenceResolve(ws: SpecWorkspace, fromChapterKey: string, link: LinkTarget): ResolvedLink {
  if (link.chapter) {
    const key = resolveChapterKey(
      ws.chapters.map((c) => c.key),
      link.chapter
    );
    const chapter = key === null ? null : (ws.chapterByKey.get(key) ?? null);
    if (!chapter) return { kind: 'broken' };
    if (!link.sectionId) return { kind: 'chapter', chapterKey: chapter.key };
    return referenceFragment(chapter, link.sectionId) ?? { kind: 'broken' };
  }
  if (!link.sectionId) return { kind: 'broken' };
  const here = ws.chapterByKey.get(fromChapterKey);
  const local = here && referenceFragment(here, link.sectionId);
  if (local) return local;
  return referencePick(ws.sections.filter((s) => s.id === link.sectionId)) ?? { kind: 'broken' };
}

function referenceBacklinks(ws: SpecWorkspace): Map<string, string[]> {
  const backlinks = new Map<string, string[]>();
  for (const section of ws.sections) {
    for (const link of section.links) {
      const resolved = referenceResolve(ws, section.chapterKey, link);
      if (resolved.kind !== 'section' || resolved.ref === section.ref) continue;
      const list = backlinks.get(resolved.ref) ?? [];
      if (!list.includes(section.ref)) list.push(section.ref);
      backlinks.set(resolved.ref, list);
    }
  }
  return backlinks;
}

const paths = ['01-intro.md', '03-intro.md', 'intro.md', 'guide/intro.md', 'b/intro.md', 'Guide.md', '02-guide.md', 'a/b/Notes.md', 'notes.md'];
const names = ['intro', 'Intro', '01-intro', 'guide', 'guide/intro', 'Guide.md', 'notes', 'a/b/notes', 'missing', ''];
const titles = ['Overview', 'Details', 'overview', 'Open questions', 'Details', 'Run', 'A & B'];
const ids = ['overview', 'details', 'details-2', 'run', 'pinned', 'a-b', 'nothing'];

const linkText = fc.oneof(
  fc.constantFrom(...names).map((name) => `[[${name}]]`),
  fc.tuple(fc.constantFrom(...names), fc.constantFrom(...ids, ...titles)).map(([name, frag]) => `[[${name}#${frag}]]`),
  fc.constantFrom(...ids, ...titles).map((frag) => `[[#${frag}]]`)
);

const sectionText = fc
  .record({
    level: fc.integer({ min: 1, max: 4 }),
    title: fc.constantFrom(...titles),
    marker: fc.option(fc.constantFrom(...ids), { nil: null }),
    links: fc.array(linkText, { maxLength: 3 }),
  })
  .map(({ level, title, marker, links }) => {
    const heading = `${'#'.repeat(level)} ${title}${marker ? ` <!-- section:id="${marker}" -->` : ''}`;
    return `${heading}\n\n${links.join(' ')}\n`;
  });

const chapterText = fc
  .tuple(fc.option(fc.constantFrom(...names), { nil: null }), fc.array(sectionText, { maxLength: 6 }))
  .map(([parent, sections]) => `${parent ? `---\nparent: "[[${parent}]]"\n---\n` : ''}${sections.join('\n')}`);

function fileOf(path: string, content: string): SpecFileData {
  return { path, content, hash: hashText(content), mtimeMs: 0 };
}

const workspaceFiles = fc
  .uniqueArray(fc.constantFrom(...paths), { minLength: 1, maxLength: paths.length })
  .chain((chosen) => fc.tuple(...chosen.map((path) => chapterText.map((content) => fileOf(path, content)))));

const edit = fc.oneof(
  fc.record({ kind: fc.constant('append' as const), at: fc.nat(), text: fc.oneof(linkText, fc.constant('plain words')) }),
  fc.record({ kind: fc.constant('replace' as const), at: fc.nat(), content: chapterText }),
  fc.record({ kind: fc.constant('remove' as const), at: fc.nat() }),
  fc.record({ kind: fc.constant('add' as const), path: fc.constantFrom(...paths), content: chapterText })
);

type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never;

function applyEdit(files: SpecFileData[], change: Edit): SpecFileData[] {
  if (change.kind === 'add') {
    return files.some((f) => f.path === change.path) ? files : [...files, fileOf(change.path, change.content)];
  }
  if (files.length === 0) return files;
  const at = change.at % files.length;
  if (change.kind === 'remove') return files.filter((_, i) => i !== at);
  return files.map((file, i) => {
    if (i !== at) return file;
    return fileOf(file.path, change.kind === 'append' ? `${file.content}\n${change.text}\n` : change.content);
  });
}

function everyResolution(ws: SpecWorkspace): ResolvedLink[] {
  return ws.sections.flatMap((section) => section.links.map((link) => resolveLink(ws, section.chapterKey, link)));
}

function everyReferenceResolution(ws: SpecWorkspace): ResolvedLink[] {
  return ws.sections.flatMap((section) => section.links.map((link) => referenceResolve(ws, section.chapterKey, link)));
}

describe('the indexed workspace', () => {
  it('resolves every link exactly as a search of the whole workspace does', () => {
    fc.assert(
      fc.property(workspaceFiles, (files) => {
        const ws = buildWorkspace(files);
        expect(everyResolution(ws)).toEqual(everyReferenceResolution(ws));
        expect(computeBacklinks(ws)).toEqual(referenceBacklinks(ws));
      }),
      { numRuns: 300 }
    );
  });

  it('gives the same workspace, links and backlinks after any edits as building from scratch', () => {
    fc.assert(
      fc.property(workspaceFiles, fc.array(edit, { minLength: 1, maxLength: 8 }), (start, edits) => {
        let files: SpecFileData[] = start;
        let ws = buildWorkspace(files);
        computeBacklinks(ws);
        for (const change of edits) {
          files = applyEdit(files, change);
          ws = buildWorkspace(files, ws);
          const fresh = buildWorkspace(files);
          expect(ws).toEqual(fresh);
          expect(computeBacklinks(ws)).toEqual(referenceBacklinks(fresh));
          expect(everyResolution(ws)).toEqual(everyReferenceResolution(fresh));
          for (const section of ws.sections) expect(getLineage(ws, section)).toEqual(getLineage(fresh, section));
        }
      }),
      { numRuns: 200 }
    );
  });

  it('keeps an unchanged chapter as the same object, and parses a changed one again', () => {
    fc.assert(
      fc.property(workspaceFiles, fc.nat(), (files, pick) => {
        const before = buildWorkspace(files);
        const at = pick % files.length;
        const edited = files.map((file, i) => (i === at ? fileOf(file.path, `${file.content}\nmore\n`) : file));
        const after = buildWorkspace(edited, before);
        for (const chapter of after.chapters) {
          const old = before.chapterByKey.get(chapter.key);
          if (chapter.path === files[at].path) expect(chapter).not.toBe(old);
          else expect(chapter).toBe(old);
        }
      }),
      { numRuns: 200 }
    );
  });

  it('parses a chapter again when its hash changes though its text does not', () => {
    const before = buildWorkspace([{ path: 'a.md', content: '# A\n', hash: 'one', mtimeMs: 0 }]);
    const after = buildWorkspace([{ path: 'a.md', content: '# A\n', hash: 'two', mtimeMs: 0 }], before);
    expect(after.chapters[0]).not.toBe(before.chapters[0]);
    expect(after.chapters[0].hash).toBe('two');
  });
});
