import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildWorkspace,
  chapterKeyOf,
  comparePaths,
  computeBacklinks,
  extractLinks,
  fencedLines,
  getAncestors,
  getChildren,
  getDescendants,
  getLineage,
  getSiblings,
  hashText,
  navigate,
  parseChapter,
  parseHeadingLine,
  parseMarker,
  renamedChapterName,
  resolveChapter,
  resolveChapterKey,
  resolveLink,
  resolveStoredRef,
  slugify,
  splitRef,
  titleFromPath,
} from '../../src/core';
import type { Chapter, Section, SpecFileData, SpecWorkspace } from '../../src/core';
import {
  CHAPTER_NAMES,
  DOCUMENT_LINES,
  DOCUMENT_OPENERS,
  FORM_LINES,
  FRAGMENT_SETS,
  PARSE_LINES,
  PATHS,
  ROOT,
  WORKSPACE_LINES,
  WORKSPACE_OPENERS,
  namedSpecs,
  namedTexts,
  testTexts,
} from './core-doc/inputs';
import { type Alphabet, Random, randomDocument, randomText } from './core-doc/random';

const OUT = join(ROOT, 'crates/sakuban-core/tests/golden');
const BATCH = 50;

const digest = (value: unknown): string => hashText(JSON.stringify(value));

function batched(digests: string[]): string[] {
  const out: string[] = [];
  for (let at = 0; at < digests.length; at += BATCH) out.push(hashText(digests.slice(at, at + BATCH).join('')));
  return out;
}

function save(name: string, value: unknown): void {
  mkdirSync(OUT, { recursive: true });
  const text = JSON.stringify(value, null, 1);
  writeFileSync(join(OUT, `${name}.json`), `${text}\n`);
  console.log(`${name}.json ${Math.round(text.length / 1024)} KB`);
}

export function plainChapter(chapter: Chapter) {
  const frontmatter = Object.fromEntries(Object.entries(chapter.frontmatter).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { ...chapter, frontmatter, bomLength: chapter.bomLength * 3 };
}

function shownChapter(chapter: Chapter) {
  const { content: _content, lines, ...shown } = plainChapter(chapter);
  return { ...shown, lines: digest(lines) };
}

function everyReading(text: string) {
  const heading = parseHeadingLine(text);
  const marker = parseMarker(text);
  return [
    slugify(text),
    heading && [heading.level, heading.title, heading.marker],
    marker && [marker.marker, marker.index, marker.length],
    extractLinks(text),
    fencedLines(text.split('\n')),
    chapterKeyOf(text),
    titleFromPath(text),
    plainChapter(parseChapter({ path: 'doc.md', content: text })),
  ];
}

function everyDocument(alphabet: readonly string[], most: number): string[] {
  const contents = [''];
  let frontier: string[][] = [[]];
  for (let length = 1; length <= most; length++) {
    frontier = frontier.flatMap((prefix) => alphabet.map((line) => [...prefix, line]));
    contents.push(...frontier.map((lines) => lines.join('\n')));
  }
  return contents;
}

const parsed = (content: string) => digest(plainChapter(parseChapter({ path: 'doc.md', content })));

function unicodeBlocks() {
  const blocks: Array<{ slugs: string; lower: string; titles: string }> = [];
  for (let start = 0; start <= 0x10ffff; start += 1024) {
    const letters: string[] = [];
    for (let code = start; code < start + 1024; code++) {
      if (code < 0xd800 || code > 0xdfff) letters.push(String.fromCodePoint(code));
    }
    blocks.push({
      slugs: hashText(letters.map((letter) => slugify(`a${letter}b`)).join('\n')),
      lower: hashText(letters.map((letter) => letter.toLowerCase()).join('\n')),
      titles: hashText(letters.map((letter) => titleFromPath(`${letter}x.md`)).join('\n')),
    });
  }
  return blocks;
}

function spaces(): number[] {
  return Array.from({ length: 0x10000 }, (_, code) => code).filter((code) => /\s/.test(String.fromCharCode(code)) && String.fromCharCode(code).trim() === '');
}

function seeded(name: string, runs: number, alphabet: Alphabet, one: (random: Random) => string) {
  const seeds = Array.from({ length: runs }, (_, index) => 7001 + index * 97);
  return {
    name,
    ...alphabet,
    each: BATCH,
    runs: seeds.map((seed) => {
      const random = new Random(seed);
      return [seed, hashText(Array.from({ length: BATCH }, () => one(random)).join(''))];
    }),
  };
}

function parseGolden() {
  const documents = { openers: DOCUMENT_OPENERS, pieces: DOCUMENT_LINES, most: 24 };
  return {
    batch: BATCH,
    spaces: spaces(),
    unicode: unicodeBlocks(),
    texts: testTexts().map((text) => [text, digest(everyReading(text))]),
    named: namedTexts().map(({ name, path, content }) => ({ name, path, content, chapter: shownChapter(parseChapter({ path, content })) })),
    enumerated: [
      { alphabet: PARSE_LINES, most: 4 },
      { alphabet: FORM_LINES, most: 3 },
    ].map(({ alphabet, most }) => ({ alphabet, most, digests: batched(everyDocument(alphabet, most).map(parsed)) })),
    documents: seeded('documents', 400, documents, (random) => parsed(randomDocument(random, documents))),
    fragments: FRAGMENT_SETS.map(({ name, openers, pieces }) => {
      const alphabet = { openers, pieces, most: 12 };
      return seeded(name, 200, alphabet, (random) => digest(everyReading(randomText(random, alphabet))));
    }),
  };
}

const fileOf = (path: string, content: string, hash = hashText(content)): SpecFileData => ({ path, content, hash, mtimeMs: 0 });

function everyRelation(ws: SpecWorkspace, names: readonly string[]) {
  const refs = (sections: Section[]) => sections.map((section) => section.ref);
  return {
    chapters: ws.chapters.map((chapter) => {
      const from = (key: string) => (link: Parameters<typeof resolveLink>[2]) => resolveLink(ws, key, link);
      return {
        key: chapter.key,
        path: chapter.path,
        hash: chapter.hash,
        preambleLinks: chapter.preambleLinks.map(from(chapter.key)),
        parent: chapter.parent && resolveLink(ws, chapter.key, chapter.parent),
        sections: chapter.sections.map((section) => ({
          ref: section.ref,
          links: section.links.map(from(chapter.key)),
          linksFromNowhere: section.links.map(from('not-a-chapter')),
          ancestors: refs(getAncestors(ws, section)),
          descendants: refs(getDescendants(ws, section)),
          children: refs(getChildren(ws, section)),
          siblings: refs(getSiblings(ws, section)),
          lineage: getLineage(ws, section).map((step) => (step.kind === 'preamble' ? step.chapter.key : step.section.ref)),
          moves: (['prev', 'next', 'parent', 'child'] as const).map((direction) => navigate(ws, section.ref, direction)),
          stored: resolveStoredRef(ws, `gone#${section.id}`)?.ref ?? null,
        })),
      };
    }),
    order: refs(ws.sections),
    start: [navigate(ws, null, 'prev'), navigate(ws, 'gone#gone', 'child')],
    names: names.map((name) => resolveChapter(ws, name)?.key ?? null),
    backlinks: [...computeBacklinks(ws)].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  };
}

function randomFiles(random: Random, documents: Alphabet): SpecFileData[] {
  const chosen = PATHS.filter(() => random.below(2) === 0);
  return chosen.map((path) => fileOf(path, randomDocument(random, documents)));
}

function editedFiles(random: Random, files: SpecFileData[], documents: Alphabet): SpecFileData[] {
  const kind = random.below(8);
  const at = random.below(Math.max(files.length, 1));
  const path = random.pick(PATHS);
  const text = randomDocument(random, documents);
  const isFree = !files.some((file) => file.path === path);
  if (kind === 0) return isFree ? [...files, fileOf(path, text)] : files;
  if (files.length === 0) return files;
  const file = files[at];
  const changed = {
    1: () => fileOf(file.path, `${file.content}\n${random.pick(documents.pieces)}\n`),
    2: () => fileOf(file.path, `${file.content}\n${random.pick(documents.pieces)}\n`),
    3: () => fileOf(file.path, text),
    4: () => fileOf(file.path, file.content, `${file.hash}x`),
    5: () => fileOf(file.path.endsWith('.md') ? `${file.path.slice(0, -3)}.MD` : `${file.path.slice(0, -3)}.md`, file.content),
    6: () => (isFree ? fileOf(path, file.content) : file),
  }[kind];
  if (!changed) return files.filter((_, index) => index !== at);
  const next = changed();
  return files.map((other, index) => (index === at ? next : other));
}

function randomKeys(random: Random): string[] {
  const count = 1 + random.below(5);
  return Array.from({ length: count }, () => chapterKeyOf(random.pick(PATHS)));
}

function renaming(random: Random) {
  const keys = randomKeys(random);
  const from = random.pick(keys);
  const to = chapterKeyOf(random.pick(PATHS));
  const name = random.below(3) === 0 ? random.pick(CHAPTER_NAMES) : from;
  const base = random.below(2) === 0 ? name : name.split('/').at(-1)!.replace(/^\d+[-_. ]*/, '');
  const written = `${random.pick(['', ' ', '\u00a0'])}${base}${random.pick(['', '.md', '.MD'])}${random.pick(['', '  ', '\ufeff'])}`;
  return [resolveChapterKey(keys, written), renamedChapterName(keys, written, from, to)];
}

function workspaceGolden() {
  const documents = { openers: WORKSPACE_OPENERS, pieces: WORKSPACE_LINES, most: 14 };
  const paths = FRAGMENT_SETS.find((set) => set.name === 'paths')!;
  const pathAlphabet = { openers: paths.openers, pieces: paths.pieces, most: 6 };
  const everyPath = [...PATHS, '10-b.md', '2-a.md', 'part/1.md', '1-z.md', 'Part/0.md', '01-a.md', '1-a.md', 'a.md', 'A.md', 'part.md', 'part/1/2.md', '1.md', '1', '', '\ue000.md', '\u{10000}.md', '99999999999999999999.md', '100000000000000000000.md'];
  return {
    names: CHAPTER_NAMES,
    paths: PATHS,
    specs: namedSpecs().map(({ name, files }) => {
      const ws = buildWorkspace(files.map(({ path, content }) => fileOf(path, content)));
      return { name, files: files.map(({ path, content }) => [path, content]), relations: everyRelation(ws, CHAPTER_NAMES) };
    }),
    compared: everyPath.map((a) => [a, everyPath.map((b) => Math.sign(comparePaths(a, b)))]),
    refs: ['backend/01-notes#api', '10-server', '#a', 'a#', 'a#b#c', ''].map((ref) => [ref, Object.values(splitRef(ref))]),
    randomPaths: seeded('paths', 100, pathAlphabet, (random) =>
      String(Math.sign(comparePaths(randomText(random, pathAlphabet), randomText(random, pathAlphabet))))
    ),
    renames: seeded('renames', 100, pathAlphabet, (random) => digest(renaming(random))),
    edits: {
      ...documents,
      runs: Array.from({ length: 250 }, (_, index) => {
        const seed = 40_009 + index * 31;
        const random = new Random(seed);
        let files = randomFiles(random, documents);
        let ws = buildWorkspace(files);
        const steps = [digest(everyRelation(ws, CHAPTER_NAMES))];
        for (let step = 0; step < 12; step++) {
          files = editedFiles(random, files, documents);
          ws = buildWorkspace(files, ws);
          steps.push(digest(everyRelation(ws, CHAPTER_NAMES)));
        }
        return [seed, steps];
      }),
    },
  };
}

save('doc-parse', parseGolden());
save('doc-workspace', workspaceGolden());
