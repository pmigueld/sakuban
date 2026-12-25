import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chapterKeyOf, extractLinks, fencedLines, hashText, parseChapter, parseHeadingLine, parseMarker, slugify, titleFromPath } from '../../src/core';
import type { Chapter } from '../../src/core';
import { DOCUMENT_LINES, DOCUMENT_OPENERS, FORM_LINES, FRAGMENT_SETS, PARSE_LINES, ROOT, namedTexts, testTexts } from './core-doc/inputs';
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

save('doc-parse', parseGolden());
