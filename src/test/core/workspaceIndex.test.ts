import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  buildWorkspace,
  computeBacklinks,
  getAncestors,
  hashText,
  getLineage,
  navigate,
  resolveChapter,
  resolveChapterKey,
  resolveLink,
  sectionInChapter,
  slugify,
} from '../../core';
import type { Chapter, LinkTarget, ResolvedLink, Section, SpecFileData } from '../../core';
import type { LineageStep, SpecWorkspace } from '../../core/workspace';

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

function referenceChapter(ws: SpecWorkspace, name: string): Chapter | null {
  const key = resolveChapterKey(
    ws.chapters.map((c) => c.key),
    name
  );
  return key === null ? null : (ws.chapterByKey.get(key) ?? null);
}

function referenceResolve(ws: SpecWorkspace, fromChapterKey: string, link: LinkTarget): ResolvedLink {
  if (link.chapter) {
    const chapter = referenceChapter(ws, link.chapter);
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

function referenceLineage(ws: SpecWorkspace, section: Section): LineageStep[] {
  const seen = new Set<string>();
  const parentOf = (chapter: Chapter): Section | null => {
    if (!chapter.parent) return null;
    const resolved = referenceResolve(ws, chapter.key, chapter.parent);
    if (resolved.kind !== 'section' || resolved.chapterKey === chapter.key) return null;
    return ws.sectionByRef.get(resolved.ref) ?? null;
  };
  const walk = (s: Section): LineageStep[] => {
    const chapter = ws.chapterByKey.get(s.chapterKey);
    if (!chapter || seen.has(chapter.key)) return [];
    seen.add(chapter.key);
    const steps: LineageStep[] = [];
    const parent = parentOf(chapter);
    if (parent && !seen.has(parent.chapterKey)) steps.push(...walk(parent), { kind: 'section', section: parent });
    if (chapter.preamble) steps.push({ kind: 'preamble', chapter });
    for (const ancestor of getAncestors(ws, s)) steps.push({ kind: 'section', section: ancestor });
    return steps;
  };
  return walk(section);
}

function forwardScanEnds(chapter: Chapter): number[] {
  return chapter.sections.map((section, i) => {
    for (let j = i + 1; j < chapter.sections.length; j++) {
      if (chapter.sections[j].level <= section.level) return chapter.sections[j].headingLine;
    }
    return chapter.lines.length;
  });
}

const paths = [
  '01-intro.md',
  '03-intro.md',
  'intro.md',
  'guide/intro.md',
  'b/intro.md',
  'Guide.md',
  '02-guide.md',
  'a/b/Notes.md',
  'notes.md',
  '07.md',
  '7.md',
];
const names = ['intro', 'Intro', '01-intro', 'guide', 'guide/intro', 'Guide.md', 'notes', 'a/b/notes', '07', '7', 'missing', '', ' intro.MD '];
const titles = ['Overview', 'Details', 'overview', 'Open questions', 'Details', 'Run', 'A & B', 'A B', 'A_B', '', '!!!'];
const ids = ['overview', 'details', 'details-2', 'run', 'pinned', 'a-b', 'Overview', 'nothing', 'section'];

const fragment = fc.constantFrom(...ids, ...titles);

const linkText = fc.oneof(
  fc.constantFrom(...names).map((name) => `[[${name}]]`),
  fc.tuple(fc.constantFrom(...names), fragment).map(([name, frag]) => `[[${name}#${frag}]]`),
  fragment.map((frag) => `[[#${frag}]]`)
);

const sectionText = fc
  .record({
    level: fc.integer({ min: 1, max: 6 }),
    title: fc.constantFrom(...titles),
    marker: fc.option(fc.constantFrom(...ids), { nil: null }),
    links: fc.array(linkText, { maxLength: 3 }),
    fenced: fc.boolean(),
  })
  .map(({ level, title, marker, links, fenced }) => {
    const heading = `${'#'.repeat(level)} ${title}${marker ? ` <!-- section:id="${marker}" -->` : ''}`;
    return `${heading}\n\n${links.join(' ')}\n${fenced ? '\n```\n# not a heading\n```\n' : ''}`;
  });

const parentLine = fc.oneof(
  fc.constantFrom(...names).map((name) => `[[${name}]]`),
  fc.tuple(fc.constantFrom(...names), fragment).map(([name, frag]) => `[[${name}#${frag}]]`)
);

const chapterText = fc
  .tuple(
    fc.option(parentLine, { nil: null }),
    fc.option(fc.array(linkText, { minLength: 1, maxLength: 2 }), { nil: null }),
    fc.array(sectionText, { maxLength: 6 })
  )
  .map(
    ([parent, preamble, sections]) =>
      `${parent ? `---\nparent: "${parent}"\n---\n` : ''}${preamble ? `Before any heading ${preamble.join(' ')}\n\n` : ''}${sections.join('\n')}`
  );

function fileOf(path: string, content: string, hash = hashText(content)): SpecFileData {
  return { path, content, hash, mtimeMs: 0 };
}

const workspaceFiles = fc
  .uniqueArray(fc.constantFrom(...paths), { minLength: 1, maxLength: paths.length })
  .chain((chosen) => fc.tuple(...chosen.map((path) => chapterText.map((content) => fileOf(path, content)))));

const edit = fc.oneof(
  fc.record({ kind: fc.constant('append' as const), at: fc.nat(), text: fc.oneof(linkText, fc.constant('plain words')) }),
  fc.record({ kind: fc.constant('replace' as const), at: fc.nat(), content: chapterText }),
  fc.record({ kind: fc.constant('remove' as const), at: fc.nat() }),
  fc.record({ kind: fc.constant('add' as const), path: fc.constantFrom(...paths), content: chapterText }),
  fc.record({ kind: fc.constant('rehash' as const), at: fc.nat(), hash: fc.string({ minLength: 1, maxLength: 4 }) }),
  fc.record({ kind: fc.constant('recase' as const), at: fc.nat() }),
  fc.record({ kind: fc.constant('rename' as const), at: fc.nat(), path: fc.constantFrom(...paths) }),
  fc.record({ kind: fc.constant('retitle' as const), at: fc.nat(), from: fc.constantFrom('A B', 'A_B', 'Details'), to: fc.constantFrom('A B', 'A_B', 'Details', 'Run') })
);

type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never;

function recased(path: string): string {
  return path.endsWith('.md') ? `${path.slice(0, -3)}.MD` : `${path.slice(0, -3)}.md`;
}

function applyEdit(files: SpecFileData[], change: Edit): SpecFileData[] {
  if (change.kind === 'add') {
    return files.some((f) => f.path === change.path) ? files : [...files, fileOf(change.path, change.content)];
  }
  if (files.length === 0) return files;
  const at = change.at % files.length;
  if (change.kind === 'remove') return files.filter((_, i) => i !== at);
  return files.map((file, i) => {
    if (i !== at) return file;
    switch (change.kind) {
      case 'append':
        return fileOf(file.path, `${file.content}\n${change.text}\n`);
      case 'replace':
        return fileOf(file.path, change.content);
      case 'rehash':
        return fileOf(file.path, file.content, change.hash);
      case 'recase':
        return fileOf(recased(file.path), file.content);
      case 'rename':
        return files.some((f) => f.path === change.path) ? file : fileOf(change.path, file.content);
      case 'retitle':
        return fileOf(file.path, file.content.split(` ${change.from}`).join(` ${change.to}`));
    }
  });
}

function everyLink(ws: SpecWorkspace): Array<[string, LinkTarget]> {
  return [
    ...ws.chapters.flatMap((chapter) => [
      ...chapter.preambleLinks.map((link): [string, LinkTarget] => [chapter.key, link]),
      ...(chapter.parent ? [[chapter.key, chapter.parent] as [string, LinkTarget]] : []),
    ]),
    ...ws.sections.flatMap((section) => section.links.map((link): [string, LinkTarget] => [section.chapterKey, link])),
    ...ws.sections.flatMap((section) => section.links.map((link): [string, LinkTarget] => ['not-a-chapter', link])),
  ];
}

function expectSameAsReference(ws: SpecWorkspace, reference: SpecWorkspace): void {
  expect(everyLink(ws).map(([from, link]) => resolveLink(ws, from, link))).toEqual(
    everyLink(reference).map(([from, link]) => referenceResolve(reference, from, link))
  );
  for (const name of names) expect(resolveChapter(ws, name)?.key ?? null).toBe(referenceChapter(reference, name)?.key ?? null);
  expect(computeBacklinks(ws)).toEqual(referenceBacklinks(reference));
  ws.sections.forEach((section, i) => expect(getLineage(ws, section)).toEqual(referenceLineage(reference, reference.sections[i])));
  for (const chapter of ws.chapters) expect(chapter.sections.map((s) => s.subtreeEndLine)).toEqual(forwardScanEnds(chapter));
}

describe('the indexed workspace', () => {
  it('resolves every link, chapter name and lineage exactly as a search of the whole workspace does', () => {
    fc.assert(
      fc.property(workspaceFiles, (files) => {
        const ws = buildWorkspace(files);
        expectSameAsReference(ws, ws);
      }),
      { numRuns: 150 }
    );
  });

  it('gives the same workspace, links, lineages and backlinks after any edits as building from scratch, whether or not the first was ever indexed', () => {
    fc.assert(
      fc.property(workspaceFiles, fc.array(edit, { minLength: 1, maxLength: 6 }), fc.boolean(), (start, edits, indexedFirst) => {
        let files: SpecFileData[] = start;
        let ws = buildWorkspace(files);
        if (indexedFirst) computeBacklinks(ws);
        const history: Array<[SpecWorkspace, SpecFileData[]]> = [[ws, files]];
        for (const change of edits) {
          files = applyEdit(files, change);
          ws = buildWorkspace(files, ws);
          const fresh = buildWorkspace(files);
          expect(ws).toEqual(fresh);
          expectSameAsReference(ws, fresh);
          history.push([ws, files]);
        }
        for (const [earlier, earlierFiles] of history) expectSameAsReference(earlier, buildWorkspace(earlierFiles));
      }),
      { numRuns: 25 }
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
          else expect<Chapter | undefined>(chapter).toBe(old);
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

  it('gives a path named twice two chapters, and navigates them as building from scratch does', () => {
    const file = fileOf('a.md', '# A\n\n## B\n');
    const fresh = buildWorkspace([file, file]);
    const reused = buildWorkspace([file, file], fresh);
    expect(reused.chapters[0]).not.toBe(reused.chapters[1]);
    for (const ref of ['a#a', 'a#b']) {
      for (const direction of ['prev', 'next', 'parent', 'child'] as const) {
        expect(navigate(reused, ref, direction)).toBe(navigate(fresh, ref, direction));
      }
    }
  });
});
