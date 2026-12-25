import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wikilinksToMarkdown } from '../../src/features/document/Markdown';

const OUT = join(import.meta.dir, '../../crates/sakuban-ui/tests/kit/links.json');

const NAMED = [
  'See [[03-execution#runs|the runs]].',
  'See [[#usage]].',
  'See [[05-server]].',
  'Nothing to see',
  '`[[#usage]]` and [[#usage]]',
  '``[[#a`` [[#b]]',
  '```\n[[#a]]\n```\n[[#b]]',
  '~~~\n[[#a]]\n~~~',
  '[[#a|C:\\dir\\]]',
  '[[#a|a [b] c]]',
  '[[]] [[|x]] [[ # ]]',
  '[[a|`b`]] `[[c]]`',
  '[[a|`b]] `[[c]]` [[d]]',
  '[[a]][[b]][[c#d|e]]',
  '[[ a # b | c ]]',
  '- [[a]]\n- [[b#c]]\n\n> [[#d]]',
];

const TOKENS = ['[[', '[[', ']]', ']]', '#', '|', '`', '``', 'a', 'b', ' ', '\\', '[', ']', '\n', '\n```\n', '[[a]]', '[[#b|c]]'];
let seed = 20260101;
const next = (below: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * below);
};
const random = Array.from({ length: 600 }, () => Array.from({ length: 2 + next(11) }, () => TOKENS[next(TOKENS.length)]).join(''));

const WIKI = /\]\(#wiki\?([^)]*)\)/g;
const cases = [...NAMED, ...new Set(random)].map((source) => {
  const targets: Array<[string | null, string | null, boolean]> = [];
  const written = wikilinksToMarkdown(source).replace(WIKI, (_, query: string) => {
    const read = new URLSearchParams(query);
    targets.push([read.get('c'), read.get('s'), read.get('auto') === '1']);
    return `](sakuban-link:${targets.length - 1})`;
  });
  return { source, written, targets };
});

writeFileSync(OUT, `[\n${cases.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`);
console.log(`${cases.length} texts, ${cases.reduce((sum, entry) => sum + entry.targets.length, 0)} links`);
