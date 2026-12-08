import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import {
  LinkTarget,
  Section,
  SpecWorkspace,
  buildWorkspace,
  comparePaths,
  computeBacklinks,
  getAncestors,
  getChildren,
  getDescendants,
  getLineage,
  getSection,
  getSiblings,
  navigate,
  renamedChapterName,
  resolveChapter,
  resolveChapterKey,
  resolveLink,
  resolveStoredRef,
  sectionInChapter,
  slugify,
  splitRef,
} from '../../core';
import { fileData, specFromPlans, specPlansArbitrary } from './coreArbitraries';

const WORKSPACE_RUNS = 150;

function aliasesOf(key: string): string[] {
  const base = key.split('/').pop() ?? key;
  return [key, base, base.replace(/^\d+[-_. ]*/, '')];
}

function oracleChapterKey(keys: readonly string[], name: string): string | null {
  const wanted = name.trim().replace(/\.md$/i, '').toLowerCase();
  if (!wanted) return null;
  for (let rank = 0; rank < 3; rank += 1) {
    for (const key of keys) if (aliasesOf(key)[rank].toLowerCase() === wanted) return key;
  }
  return null;
}

function wholeWorkspace(plans: Parameters<typeof specFromPlans>[0]): SpecWorkspace {
  return buildWorkspace(specFromPlans(plans));
}


const TIMEOUT = 30_000;

describe('chapter name resolution', () => {
  const POOL = ['01-vision.md', 'vision.md', '02-execution.md', '03-execution.md', 'part/01-execution.md', '10-server.md'];
  const subsets: string[][] = [];
  for (let size = 1; size <= 3; size += 1) {
    const walk = (start: number, chosen: string[]) => {
      if (chosen.length === size) {
        subsets.push([...chosen]);
        return;
      }
      for (let index = start; index < POOL.length; index += 1) walk(index + 1, [...chosen, POOL[index]]);
    };
    walk(0, []);
  }
  const workspaces = subsets.map((paths) => buildWorkspace(paths.map((path) => fileData(path, '# Top\n\nBody.'))));

  it('every key set of up to three chapters out of six resolves names by full key, then file name, then the name without its number', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    let checked = 0;
    for (const workspace of workspaces) {
      const keys = workspace.chapters.map((chapter) => chapter.key);
      const names = new Set<string>(['', '   ', 'nope', 'execution.md']);
      for (const key of keys) {
        for (const alias of aliasesOf(key)) {
          names.add(alias);
          names.add(alias.toUpperCase());
          names.add(`${alias}.md`);
          names.add(` ${alias} `);
        }
      }
      for (const name of names) {
        checked += 1;
        const resolved = resolveChapterKey(keys, name);
        if (resolved !== oracleChapterKey(keys, name)) violations.push(`${JSON.stringify(keys)} ${JSON.stringify(name)}`);
        if (resolved === null) continue;
        const chapter = workspace.chapterByKey.get(resolved)!;
        for (const section of chapter.sections) {
          for (const from of keys) {
            const link = resolveLink(workspace, from, { chapter: name, sectionId: section.id, label: null });
            if (link.kind !== 'section' || link.ref !== section.ref) {
              violations.push(`${JSON.stringify(keys)} ${JSON.stringify(name)} ${section.ref}`);
            }
          }
        }
        if (!aliasesOf(resolved).some((alias) => alias.toLowerCase() === name.trim().replace(/\.md$/i, '').toLowerCase())) {
          violations.push(`invented ${JSON.stringify(keys)} ${JSON.stringify(name)}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(800);
    expect(violations).toEqual([]);
  });

  it('a chapter’s own key, its file name and its name without a number resolve to itself whenever no other chapter claims the name first', { timeout: TIMEOUT }, () => {
    for (const workspace of workspaces) {
      const keys = workspace.chapters.map((chapter) => chapter.key);
      for (const key of keys) {
        expect(resolveChapterKey(keys, key)).toBe(key);
        expect(resolveChapterKey(keys, `${key}.md`)).toBe(key);
        expect(resolveChapterKey(keys, key.toUpperCase())).toBe(key);
        expect(resolveChapterKey(keys, `  ${key}  `)).toBe(key);
        expect(resolveChapter(workspace, key)?.key).toBe(key);
      }
    }
  });

  it('a renamed chapter’s new name resolves to it in the renamed key list, in the author’s spelling', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    let checked = 0;
    const keys = ['01-vision', '03-execution', 'part/04-interface'];
    for (const fromKey of keys) {
      for (const key of keys) {
        for (const toKey of ['03-running', '09-vision', 'part/05-screens', '07']) {
          const names = new Set<string>([fromKey, key]);
          for (const alias of aliasesOf(fromKey)) names.add(alias).add(` ${alias}.md `);
          for (const name of names) {
            checked += 1;
            const result = renamedChapterName(keys, name, fromKey, toKey);
            if (resolveChapterKey(keys, name) !== fromKey) {
              if (result !== null) violations.push(`foreign ${name}`);
              continue;
            }
            if (result === null) {
              violations.push(`missing ${name}`);
              continue;
            }
            const after = keys.map((candidate) => (candidate === fromKey ? toKey : candidate));
            if (resolveChapterKey(after, result) !== toKey) violations.push(`unresolved ${name} -> ${result}`);
            const trail = name.slice(name.trimEnd().length);
            const core = trail.length > 0 ? result.slice(0, result.length - trail.length) : result;
            if (/\.md$/i.test(core) !== /\.md$/i.test(name.trim())) violations.push(`extension ${name}`);
            if (name !== name.trimStart() && !result.startsWith(' ')) violations.push(`leading ${name}`);
            if (name !== name.trimEnd() && !result.endsWith(' ')) violations.push(`trailing ${name}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(violations).toEqual([]);
  });
});

describe('workspace structure', () => {
  it('building a workspace is a function of the set of files, whatever order they arrive in', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.array(fc.nat({ max: 1000 }), { minLength: 3, maxLength: 3 }), (plans, order) => {
        const files = specFromPlans(plans);
        const permutation = files
          .map((file, index) => ({ file, rank: order[index % order.length] + index / files.length }))
          .sort((a, b) => a.rank - b.rank)
          .map((entry) => entry.file);
        const first = buildWorkspace(files);
        const second = buildWorkspace(permutation);
        expect(second.chapters.map((chapter) => chapter.key)).toEqual(first.chapters.map((chapter) => chapter.key));
        expect(second.sections.map((section) => [section.ref, section.title, section.level])).toEqual(
          first.sections.map((section) => [section.ref, section.title, section.level])
        );
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('every chapter key, section id and ref is unique, the maps are exact inverses, and chapters come in path order', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        const keys = workspace.chapters.map((chapter) => chapter.key);
        expect(new Set(keys).size).toBe(keys.length);
        expect(workspace.chapterByKey.size).toBe(workspace.chapters.length);
        const refs = workspace.sections.map((section) => section.ref);
        expect(new Set(refs).size).toBe(refs.length);
        expect(workspace.sectionByRef.size).toBe(workspace.sections.length);
        for (const chapter of workspace.chapters) {
          expect(chapter.key).toBe(chapter.path.replace(/\.md$/i, ''));
          expect(workspace.chapterByKey.get(chapter.key)).toBe(chapter);
          for (const section of chapter.sections) {
            expect(section.ref).toBe(`${chapter.key}#${section.id}`);
            expect(workspace.sectionByRef.get(section.ref)).toBe(section);
            expect(workspace.sections).toContain(section);
          }
        }
        for (let index = 1; index < workspace.chapters.length; index += 1) {
          expect(comparePaths(workspace.chapters[index - 1].path, workspace.chapters[index].path)).toBeLessThanOrEqual(0);
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('comparePaths is a strict total order and orders numbers by value, not by their spelling', { timeout: TIMEOUT }, () => {
    const paths = ['10-b.md', '2-a.md', 'part/1.md', '1-z.md', 'Part/0.md', '01-a.md', '1-a.md', 'a.md', 'A.md'];
    for (const a of paths) expect(comparePaths(a, a)).toBe(0);
    for (const a of paths) {
      for (const b of paths) {
        const forward = Math.sign(comparePaths(a, b));
        const backward = Math.sign(comparePaths(b, a));
        expect(forward + backward).toBe(0);
      }
    }
    for (const a of paths) for (const b of paths) for (const c of paths) {
      if (comparePaths(a, b) < 0 && comparePaths(b, c) < 0) expect(comparePaths(a, c)).toBeLessThan(0);
    }
    expect(['10-b.md', '2-a.md'].sort(comparePaths)).toEqual(['2-a.md', '10-b.md']);
    for (const a of paths) expect(comparePaths(a, a)).toBe(0);
    if (comparePaths('a.md', 'A.md') !== 0) expect(comparePaths('a.md', 'A.md')).toBe(-comparePaths('A.md', 'a.md'));
  });
});

describe('link resolution', () => {
  it('a same-chapter link to an id beats any section elsewhere, and every section’s own id resolves to it from its own chapter', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        for (const section of workspace.sections) {
          const resolved = resolveLink(workspace, section.chapterKey, { chapter: null, sectionId: section.id, label: null });
          expect(resolved).toEqual({ kind: 'section', ref: section.ref, chapterKey: section.chapterKey, sectionId: section.id });
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('a named chapter resolves its own section ids exactly, for every equivalent spelling of its name', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        const keys = workspace.chapters.map((chapter) => chapter.key);
        for (const chapter of workspace.chapters) {
          for (const spelling of [chapter.key, chapter.path, `${chapter.key}.md`, chapter.key.toUpperCase(), ` ${chapter.key}.md `]) {
            if (resolveChapterKey(keys, spelling) !== chapter.key) continue;
            for (const section of chapter.sections) {
              const resolved = resolveLink(workspace, keys[0], { chapter: spelling, sectionId: section.id, label: null });
              expect(resolved).toEqual({ kind: 'section', ref: section.ref, chapterKey: chapter.key, sectionId: section.id });
            }
          }
          const chapterLink = resolveLink(workspace, keys[0], { chapter: chapter.key, sectionId: null, label: null });
          expect(chapterLink).toEqual(resolveChapterKey(keys, chapter.key) === chapter.key ? { kind: 'chapter', chapterKey: chapter.key } : { kind: 'broken' });
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('a fragment matches by id first and by heading text only when exactly one section has that slug', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        for (const chapter of workspace.chapters) {
          for (const section of chapter.sections) {
            const byId = resolveLink(workspace, chapter.key, { chapter: null, sectionId: section.id, label: null });
            expect(byId).toMatchObject({ kind: 'section', ref: section.ref });
            const byTitle = resolveLink(workspace, chapter.key, { chapter: null, sectionId: section.title, label: null });
            const sameSlug = chapter.sections.filter((other) => slugify(other.title) === slugify(section.title));
            const idClaimsTitle = sectionInChapter(chapter, section.title.trim()) !== null;
            if (!idClaimsTitle && sameSlug.length === 1) {
              expect(byTitle).toEqual({ kind: 'section', ref: section.ref, chapterKey: chapter.key, sectionId: section.id });
            }
            if (!idClaimsTitle && sameSlug.length > 1) {
              expect(byTitle).toMatchObject({ kind: 'ambiguous' });
              const candidates = (byTitle as { candidates: string[] }).candidates;
              expect(candidates.length).toBe(sameSlug.length);
              expect(new Set(candidates).size).toBe(candidates.length);
            }
          }
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('resolution never returns anything that does not exist, and reports broken instead of guessing', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        specPlansArbitrary,
        fc.nat({ max: 1000003 }),
        fc.nat({ max: 1000003 }),
        fc.constantFrom('id', 'title', 'chapter', 'garbage'),
        (plans, chapterSeed, fragmentSeed, kind) => {
          const workspace = wholeWorkspace(plans);
          const keys = workspace.chapters.map((chapter) => chapter.key);
          const from = keys[chapterSeed % keys.length];
          const chapter = workspace.chapters[chapterSeed % workspace.chapters.length];
          const fragment =
            kind === 'id'
              ? chapter.sections[fragmentSeed % chapter.sections.length].id
              : kind === 'title'
                ? chapter.sections[fragmentSeed % chapter.sections.length].title
                : kind === 'chapter'
                  ? null
                  : `nowhere-${fragmentSeed}`;
          const target: LinkTarget = {
            chapter: kind === 'garbage' ? null : keys[fragmentSeed % keys.length],
            sectionId: fragment,
            label: null,
          };
          const resolved = resolveLink(workspace, from, target);
          switch (resolved.kind) {
            case 'section':
              expect(workspace.sectionByRef.get(resolved.ref)).toBeDefined();
              if (target.chapter !== null) expect(resolved.ref.startsWith(`${resolveChapterKey(keys, target.chapter)}#`)).toBe(true);
              break;
            case 'chapter':
              expect(workspace.chapterByKey.has(resolved.chapterKey)).toBe(true);
              expect<string | null>(resolved.chapterKey).toBe(resolveChapterKey(keys, target.chapter!));
              break;
            case 'ambiguous':
              expect(resolved.candidates.length).toBeGreaterThan(1);
              for (const candidate of resolved.candidates) expect(workspace.sectionByRef.has(candidate)).toBe(true);
              break;
            default:
              expect(resolveLink(workspace, from, target)).toEqual({ kind: 'broken' });
          }
          expect(resolveLink(workspace, from, target)).toEqual(resolved);
        }
      ),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('a stored ref falls back only to the one marked section that still has its id', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = wholeWorkspace(plans);
        for (const section of workspace.sections) {
          expect(resolveStoredRef(workspace, section.ref)).toBe(section);
          const lost = `gone#${section.id}`;
          const marked = workspace.sections.filter((other) => other.id === section.id && other.hasMarker);
          const resolved = resolveStoredRef(workspace, lost);
          if (marked.length === 1 && !workspace.sectionByRef.has(lost)) expect(resolved).toBe(marked[0]);
          if (resolved && resolved.ref !== lost) {
            expect(resolved.hasMarker).toBe(true);
            expect<string | null>(resolved.id).toBe(splitRef(lost).sectionId);
          }
        }
        const unknown = resolveStoredRef(workspace, `gone#nowhere-${seed}`);
        expect(unknown).toBeNull();
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('a ref splits into its chapter key and section id', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        for (const section of workspace.sections) {
          expect(splitRef(section.ref)).toEqual({ chapterKey: section.chapterKey, sectionId: section.id });
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });
});

describe('backlinks', () => {
  it('computeBacklinks lists exactly the sections whose links resolve to the target, once each, never itself', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        const backlinks = computeBacklinks(workspace);
        const expected = new Map<string, string[]>();
        for (const section of workspace.sections) {
          for (const link of section.links) {
            const resolved = resolveLink(workspace, section.chapterKey, link);
            if (resolved.kind !== 'section' || resolved.ref === section.ref) continue;
            const list = expected.get(resolved.ref) ?? [];
            if (!list.includes(section.ref)) list.push(section.ref);
            expected.set(resolved.ref, list);
          }
        }
        expect(JSON.stringify([...backlinks.entries()].sort())).toBe(JSON.stringify([...expected.entries()].sort()));
        for (const [target, sources] of backlinks) {
          expect(workspace.sectionByRef.has(target)).toBe(true);
          expect(new Set(sources).size).toBe(sources.length);
          expect(sources).not.toContain(target);
          for (const source of sources) expect(workspace.sectionByRef.has(source)).toBe(true);
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });
});

describe('tree helpers', () => {
  it('ancestors, descendants, children and siblings agree with the parent links and the line ranges', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        for (const section of workspace.sections) {
          const ancestors = getAncestors(workspace, section);
          expect(ancestors.length).toBe(section.depth);
          ancestors.forEach((ancestor, index) => {
            expect(ancestor.chapterKey).toBe(section.chapterKey);
            expect(ancestor.headingLine).toBeLessThan(section.headingLine);
            expect(ancestor.subtreeEndLine).toBeGreaterThan(section.headingLine);
            if (index > 0) expect(ancestor.level).toBeGreaterThan(ancestors[index - 1].level);
          });
          if (ancestors.length > 0) expect<string | null>(ancestors[ancestors.length - 1].id).toBe(section.parentId);
          const descendants = getDescendants(workspace, section);
          const byRange = workspace.chapters
            .find((chapter) => chapter.key === section.chapterKey)!
            .sections.filter((other) => other.headingLine > section.headingLine && other.headingLine < section.subtreeEndLine);
          expect(descendants).toEqual(byRange);
          const children = getChildren(workspace, section);
          expect(children.map((child) => child.id)).toEqual(section.childIds);
          for (const child of children) expect(child.parentId).toBe(section.id);
          const siblings = getSiblings(workspace, section);
          expect(siblings).toContain(section);
          expect(siblings.every((other) => other.parentId === section.parentId && other.chapterKey === section.chapterKey)).toBe(true);
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('navigation follows the flattened reading order and the tree, and starts at the first section when the ref is unknown', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = wholeWorkspace(plans);
        const index = seed % workspace.sections.length;
        const section = workspace.sections[index];
        expect(navigate(workspace, section.ref, 'next')).toBe(index + 1 < workspace.sections.length ? workspace.sections[index + 1].ref : null);
        expect(navigate(workspace, section.ref, 'prev')).toBe(index > 0 ? workspace.sections[index - 1].ref : null);
        expect(navigate(workspace, section.ref, 'parent')).toBe(section.parentId ? `${section.chapterKey}#${section.parentId}` : null);
        expect(navigate(workspace, section.ref, 'child')).toBe(section.childIds.length > 0 ? `${section.chapterKey}#${section.childIds[0]}` : null);
        expect(navigate(workspace, 'gone#gone', 'next')).toBe(workspace.sections[0].ref);
        if (index > 0) expect(navigate(workspace, navigate(workspace, section.ref, 'prev')!, 'next')).toBe(section.ref);
        expect(getSection(workspace, section.ref)).toBe(section);
        expect(getSection(workspace, 'gone#gone')).toBeNull();
        expect(getSection(workspace, null)).toBeNull();
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });

  it('lineage is finite, names each chapter at most once, and keeps the target chapter’s preamble with its own ancestors', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = wholeWorkspace(plans);
        for (const section of workspace.sections) {
          const lineage = getLineage(workspace, section);
          const preambleChapters = lineage.filter((step) => step.kind === 'preamble').map((step) => step.chapter.key);
          expect(new Set(preambleChapters).size).toBe(preambleChapters.length);
          const refs = lineage.filter((step) => step.kind === 'section').map((step) => step.section.ref);
          expect(new Set(refs).size).toBe(refs.length);
          const chapter = workspace.chapterByKey.get(section.chapterKey)!;
          const ownPreamble = lineage.findIndex((step) => step.kind === 'preamble' && step.chapter.key === chapter.key);
          expect(ownPreamble !== -1).toBe(Boolean(chapter.preamble));
          if (ownPreamble !== -1) {
            const after = lineage.slice(ownPreamble + 1).filter((step) => step.kind === 'section');
            const ownAncestors = getAncestors(workspace, section);
            expect(after.map((step) => (step as { section: Section }).section.ref)).toEqual(ownAncestors.map((ancestor) => ancestor.ref));
            for (const step of lineage.slice(0, ownPreamble)) expect(step.kind === 'section' ? step.section.chapterKey : step.chapter.key).not.toBe(chapter.key);
            expect(lineage.filter((step) => step.kind === 'section' && step.section.chapterKey === chapter.key).length).toBe(ownAncestors.length);
          }
        }
      }),
      { numRuns: WORKSPACE_RUNS }
    );
  });
});
