import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from 'oxc-parser';

export const ROOT = join(import.meta.dir, '../../..');

export interface NamedText {
  name: string;
  path: string;
  content: string;
}

const lines = (...parts: string[]) => parts.join('\n');

export const PARSE_LINES = ['# A', '## A', '## B <!-- section:id="a" -->', '### C', '#### D', '```', '~~~', '', 'text', 'See [[#a]]'];

export const EDIT_LINES = ['# A', '## A', '## B <!-- section:id="b" -->', '### C', '', 'text', '```', 'See [[#a]]'];

export const RETURN_LINES = ['# A', '# A\r', '## B', 'text', '', '\r', 'text\r'];

export const FORM_LINES = [
  '---',
  'title: The Engine',
  'context: always',
  '...',
  '##### E',
  '###### F',
  '#',
  '##',
  '<!--',
  '## Hidden',
  '-->',
  '## G <!-- section:id="g" status="done" role="owner" context="always" -->',
  '# A\r',
  '\uFEFF# BOM',
];

export const DOCUMENT_LINES = [
  ...PARSE_LINES,
  ...FORM_LINES,
  '# New section',
  '## New section',
  '## New section',
  '# Café déjà vu',
  '## Cafe\u0301 de\u0301ja\u0300 vu',
  '## 策盤 と が',
  '### 한국어 제목',
  '## Straße & ﬁnale ½',
  '## ΟΔΥΣΣΕΥΣ',
  '## İstanbul',
  '### 🙂 Emoji 👩‍👩‍👧',
  '### 🙂',
  '## हिन्दी शीर्षक',
  '## עִבְרִית',
  '## Title ##',
  '## Title # #',
  '   ### Indented',
  '    # indented code',
  '#\tTabbed\t',
  '#hashtag',
  '####### seven',
  '## No\u00a0break\u3000space',
  '## Line\u2028separator',
  '##  <!-- section:id="only-marker" -->',
  '## C <!-- card:id="c" role="task" -->',
  '## C <!-- card:id="c" status="shipped" status="done" status="ready" -->',
  '## D <!-- section:id=" spaced " -->',
  '## D <!-- section:id="" status="ready" context="always" -->',
  '## E <!--section:id="e"--> tail',
  '## F <!-- section:id="f" bad=unquoted -->',
  '## <!-- note --> G <!-- section:id="g" -->',
  '# null',
  '# undefined',
  '````md',
  '```',
  '```',
  '~~~~',
  '~~~ `tick`',
  '``` `tick`',
  '   ```',
  '    ```',
  '```\t',
  'inline ``` fence',
  '<!-- one line --> text',
  '<!-- opens',
  'closes --> <!-- opens again',
  'code `<!--` stays',
  'split <!`x`-- comment',
  '`unclosed <!--',
  '\t',
  '\u00a0',
  '\u0085',
  '\ufeff',
  '  text with trailing  ',
  'text\rwith a lone return',
  '- [[03-execution#runs|Runs]] and [[ Execution.md #  Spaced ]]',
  '| [[a#b\\|label]] | [[c\\|d]] | [[e\\]] |',
  '`[[#code]]` ``[[#two]]`` ```[[#three]]``` [[#real]]',
  '[`x`[joined]] [[[nested]]] [[a|b|c]] [[a#b#c]]',
  '[[]] [[ ]] [[#]] [[|x]] [[a',
  '[[🙂#é|ü]] [[策盤]]',
  'parent: "[[03-execution#runs]]"',
  "title: 'Single'",
  'title: "Mismatched\'',
  'title:',
  ' indented: value',
  ': no key',
  'context: "  ALWAYS "',
  'key: a: b',
];

export const EDIT_TITLES = ['New section', 'New section', 'Alpha', 'Café', 'Saving a link', 'alpha!', '', '策盤', '## odd', 'Trailing  ', '`code` <!-- section:id="typed" -->', 'Hash #'];

export const EDIT_PIECES = [
  ...EDIT_TITLES.map((title, index) => `${'#'.repeat(1 + (index % 4))} ${title}`),
  ...EDIT_LINES,
  '',
  '',
  ...DOCUMENT_LINES,
];

export const DOCUMENT_OPENERS = [
  '',
  '',
  '',
  '\uFEFF',
  '---\ntitle: The Engine\n---\n',
  '---\r\ncontext: always\r\nparent: "[[03-execution#runs]]"\r\n---\r\n',
  '\uFEFF---\nparent: [[#a]]\n...\n',
  '---\ntitle: "  "\ncontext: sometimes\n---\n\nOpening [[#a|text]].\n\n',
];

export interface FragmentSet {
  name: string;
  openers: string[];
  pieces: string[];
}

const SPACES = [' ', '\t', '\u00a0', '\u0085', '\ufeff', '\u3000', '\u2028', '\r'];
const LETTERS = ['a', 'B', '7', '\u00c9', '\u0301', '\u03a3', '\u00df', '\ufb01', '\u00b4', '\u200b', '\u{1f642}', '\u{1d400}', '\u{10400}', '\u7b56', '\ud55c', '\u0000'];

export const FRAGMENT_SETS: FragmentSet[] = [
  { name: 'anything', openers: [''], pieces: [...SPACES, ...LETTERS, '#', '`', '```', '~~~', '<!--', '-->', '[[', ']]', '|', '\\', '"', '_', '-', '.md', '/', '\n', '\r\n', '---\n', ':', "'"] },
  { name: 'headings', openers: ['# ', '## ', '###\t', '   #### ', '    # ', '######', '#######', '#', '## <!-- section:id="x" -->'], pieces: [...SPACES, ...LETTERS, 'Title', 'two words', '#', ' #', ' ## ', '<!-- section:id="x" -->', ' <!-- card:id="y" status="done" role="z" --> '] },
  { name: 'markers', openers: ['<!-- section:id="', '<!--card:id="', '## T <!-- section:id="a"', '# <!-- card:id="b" status="ready"', '<!-- <!-- section:id="c"', '<!-- section:', '<!--\u00a0card:id="d"'], pieces: ['"', '" ', ' -->', ' -->', '-->', '--', ' ', '\u00a0', '\u0085', '\n', 'x', ' status="done"', ' status="odd"', ' status="draft"', ' role="a b"', ' a-b_1=""', ' _="\u{1f642}"', ' 1x="y"', ' bare', '="', 'z="w"', ' context="always"'] },
  { name: 'links', openers: ['', '[[', '[[a', '[[#b', '`', '[[c|'], pieces: ['[[', ']]', ']]', '[', ']', '|', '\\|', '\\', '#', '`', '``', 'a', 'b c', ' ', '\u00a0', '\u{1f642}', '\n', 'a#b'] },
  { name: 'code and comments', openers: ['', '```', '~~~~', '<!--', '````md\n'], pieces: ['`', '``', '```', '~~~', '~~~~', '<!--', '-->', '<!', '--', 'a', ' ', '\r', '\n', '\n', '\n', '\n```\n', '\n~~~\n', '    ', '# H\n', '[[x]]'] },
  { name: 'frontmatter', openers: ['---\n', '---\r\n', '--- \n', '\uFEFF---\n', ' ---\n', '----\n'], pieces: ['title', 'context', 'parent', ':', ': ', ' ', '"', "'", 'always', 'Always', '[[a#b|c]]', 'v', '\u{1f642}', '\u2028', '\u00a0', '\r', '\n', '\n', '\r\n', '\n---\n', '\n---\n', '\n...\n', '# H\n', 'text'] },
  { name: 'paths', openers: ['', '01-', 'part/02_', '\u00e9', '\u{10428}'], pieces: ['0', '12', '-', '_', '.', ' ', '/', '.md', '.MD', '.Md', 'a', 'Name', '\u00e9', '\u00df', '\u01c6', '\u7b56', '\u00a0', '\u{1f642}'] },
];

export const PATHS = [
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
  'Größe.md',
  '10 - \u7b56\u76e4.md',
  '\u{1f642}.md',
  '\uff21.md',
];

export const CHAPTER_NAMES = ['intro', 'Intro', '01-intro', 'guide', 'guide/intro', 'Guide.md', 'notes', 'a/b/notes', '07', '7', 'missing', '', ' intro.MD ', 'GRÖSSE', 'größe', '\u7b56\u76e4', '\u{1f642}', '\uff41', '.md', 'intro .md'];

const SECTION_TITLES = ['Overview', 'Details', 'overview', 'Open questions', 'Run', 'A & B', 'A B', 'A_B', '', '!!!', 'Café', 'CAFE\u0301'];
const SECTION_IDS = ['overview', 'details', 'details-2', 'run', 'pinned', 'a-b', 'Overview', 'nothing', 'section', 'cafe'];

const LINKS = [
  ...CHAPTER_NAMES.map((name) => `[[${name}]]`),
  ...CHAPTER_NAMES.flatMap((name, index) => [`[[${name}#${SECTION_IDS[index % SECTION_IDS.length]}]]`, `[[${name}#${SECTION_TITLES[index % SECTION_TITLES.length]}]]`]),
  ...SECTION_IDS.map((id) => `[[#${id}]]`),
  ...SECTION_TITLES.map((title) => `[[#${title}]]`),
];

export const WORKSPACE_LINES = [
  ...SECTION_TITLES.flatMap((title, index) => [`# ${title}`, `## ${title}`, `${'#'.repeat(3 + (index % 4))} ${title}`]),
  ...SECTION_IDS.map((id, index) => `${'#'.repeat(1 + (index % 4))} Marked <!-- section:id="${id}" -->`),
  ...LINKS,
  '',
  'text',
  '```\n# fenced\n```',
];

export const WORKSPACE_OPENERS = [
  '',
  '',
  'Opening text.\n\n',
  ...CHAPTER_NAMES.slice(0, 10).map((name, index) => `---\nparent: "[[${name}#${SECTION_IDS[index]}]]"\n---\n${index % 2 === 0 ? `See ${LINKS[index * 3]}.\n\n` : ''}`),
  '---\nparent: "[[#run]]"\n---\n',
  '---\nparent: "[[guide]]"\n---\n',
];

export const TEST_FILES: NamedText[] = [
  { name: 'server', path: '10-server.md', content: '# Server\n\nSee [[execution#runs]].\n\n## API\n\nRoutes.' },
  { name: 'execution', path: '02-execution.md', content: '# Execution\n\n## Runs\n\nUses [[#usage]] and [[10-server#api|the API]].\n\n### Detail\n\n## Usage\n\nTokens.' },
  { name: 'notes', path: 'backend/01-notes.md', content: '# Notes\n\n## API\n\nAmbiguous id. Broken: [[#nowhere]] [[missing#x]].' },
  { name: 'child', path: 'backend/02-child.md', content: '---\nparent: "[[execution#detail]]"\n---\nLead.\n\n# Child\n\n## Grandchild\n\n[[#api]] [[#Child]] [[#child]]' },
  { name: 'loop', path: 'loop/1.md', content: '---\nparent: "[[loop/2#b]]"\n---\nOne.\n\n# A' },
  { name: 'loop back', path: 'loop/2.md', content: '---\nparent: "[[loop/1#a]]"\n---\nTwo.\n\n# B' },
  { name: 'twice', path: 'loop/2.md', content: '# B\n\n[[#b]] [[#c]]\n\n# C\n\n[[#b]]' },
  { name: 'other case', path: 'loop/1.MD', content: '# A\n\n# D <!-- section:id="d" -->\n\n[[1#a]]' },
];

const AWKWARD: NamedText[] = [
  { name: 'a move that hides one heading and shows another', path: 'traded.md', content: '# P\n\n# A\n\n```\n# X\n```\n\n# S\n\n```\n' },
  { name: 'empty', path: 'empty.md', content: '' },
  { name: 'only a byte-order mark', path: 'bom.md', content: '\uFEFF' },
  { name: 'only blank lines', path: 'blank.md', content: '\r\n\r\n' },
  { name: 'byte-order mark before frontmatter', path: 'bom-front.md', content: '\uFEFF---\ntitle: T\n---\n# H' },
  { name: 'two byte-order marks', path: 'bom-two.md', content: '\uFEFF\uFEFF# H\n\nbody' },
  { name: 'CRLF', path: '03-crlf.md', content: '---\r\ntitle: Windows\r\n---\r\n\r\nLead.\r\n\r\n# A\r\nbody\r\n\r\n## B\r\nmore\r\n' },
  { name: 'mixed line endings', path: 'mixed.md', content: '# A\r\n\r\nbody one\n\n## B\r\n\r\nbody two\n' },
  { name: 'doubled carriage returns', path: 'doubled.md', content: '# A\r\r\n\r\r\nbody\r\r\n## B\r\n' },
  { name: 'lone carriage returns', path: 'lone.md', content: '# A\rbody\r## B\n# C\n' },
  { name: 'no final newline', path: 'open-ended.md', content: '# A\n\nbody' },
  { name: 'no headings', path: 'backend/03-run_engine.md', content: 'one\ntwo' },
  { name: 'frontmatter closed by dots', path: 'dots.md', content: '---\ntitle: Dots\n...\n# A' },
  { name: 'frontmatter never closed', path: 'unclosed.md', content: '---\ntitle: Never\n\n# A\n' },
  { name: 'frontmatter with odd lines', path: 'odd.md', content: '---\n# note\n  nested: 1\n: nothing\nkey only\nurl: https://a.b/c\nquoted: "a \'b\' c"\nempty: ""\nhalf: "x\nkey: 1\nkey: 2\n clé: é\nclé: "é"\n---   \n\nText' },
  { name: 'frontmatter fence with trailing spaces', path: 'spaces.md', content: '---  \ntitle: Spaced\n--- \t\n# A' },
  { name: 'empty frontmatter', path: 'front-empty.md', content: '---\n---\n# A' },
  { name: 'pinned with a parent', path: '04-child.md', content: '---\ncontext:  " Always "\nparent: "see [[03-execution#runs|Runs]] or [[x]]"\n---\n# A <!-- section:id="a" context="always" -->\n## B' },
  { name: 'fences', path: 'fences.md', content: lines('# Real', '````md', '```', '# no', '```', '````', '~~~~', '## no', '~~~', 'still', '~~~~~  ', '## Second', '``` a`b', '## Third', '    ```', '## Fourth', '```', '```js', '## no', '   ```', '## Fifth', '```') },
  { name: 'fence closed with a trailing return', path: 'fence-crlf.md', content: '# A\r\n```\r\n# no\r\n```\r\n# B\r\n[[old#x]]\r\n' },
  { name: 'comments', path: 'comments.md', content: lines('# Kept', '<!--', '## Hidden', '-->', '## After', 'Inline <!-- note --> prose <!-- open', '## Hidden too', 'closed --> # no', '`<!--` is code', '## Last', '<!-- <!-- --> <!--', '## Swallowed') },
  { name: 'duplicate titles', path: 'dupes.md', content: lines('# Overview', '## Notes', '## Notes', '## Notes!', '## Notes 2', '## Other <!-- section:id="notes" -->', '## X <!-- section:id="notes" -->', '## Notes-2', '## Notes') },
  { name: 'untitled headings', path: 'untitled.md', content: lines('#', '##', '## !!!', '### ##', '## <!-- section:id="x" -->', '#  #') },
  { name: 'levels that skip', path: 'levels.md', content: lines('### C', '# A', '#### D', '## B', '###### F', '##### E', '# Z', 'end') },
  { name: 'letters', path: '07-lettres_à la-mode.md', content: lines('## Café', '## Cafe\u0301', '## CAFÉ', '## ΣΊΣΥΦΟΣ', '## ὈΔΥΣΣΕΎΣ σ', '## İI', '## ǅ ǆ', '## ﬀ ﬃ ①②', '## Å Å', '## 가각 ガ ｶﾞ', '## ไทย', '## தமிழ்', '## 🙂🙃', '## 👩‍💻 dev', '## x\u200by', '## 𝔘𝔫𝔦', '## ½ ²', '## _a_ -b- __', '## a´b', '## ＿ａ－ｂ') },
  { name: 'links', path: 'links.md', content: lines('# L', '[[a]] [[a#b]] [[a#b|c]] [[#b]] [[a|c]] [[ a # b | c ]]', '| [[a#x\\|label]] | [[b\\|label]] | [[c\\\\|d]] |', '`[[no]]` ``[[no`]]`` ```x``` ` [[no#1]] ` [[yes]]', '`` [[odd#1]] ` [[odd#2]]', '[[[x]]] [[y]]] [[z]a]] [[w[v]]', '[[a#b#c]] [[a||b]] [[a|b|c]] [[]] [[ ]] [[|]] [[#]] [[#|x]]', '[`c`[made]]', '[[a', 'b]]', '[[é#ü|🙂]] [[A]] [[a]]') },
  { name: 'markers', path: 'markers.md', content: lines('## A <!-- section:id="a" status="ready" -->', '## B <!-- card:id="b" status="done" role="spec" -->', '## C <!-- section:id="c" status="shipped" -->', '## D <!-- section:id="d" status="odd" status="done" status="ready" x-1="é" _y="" -->', '## E <!--section:id="e"-->', '## F <!-- section:id="f"  status="done"extra="1" -->', '## G <!-- section:id="g" name=bare -->', '## H <!-- Section:id="h" -->', '## I <!-- note --> <!-- section:id="i" --> tail ##', '## J <!-- section:id="j" --> <!-- section:id="k" -->', '## K <!-- section:id="" status="blocked" -->', '## L <!-- section: id="l" -->', '## M <!--\u00a0section:id="m"\u2003status="draft"\ufeff-->') },
];

function specChapters(): NamedText[] {
  const dir = join(ROOT, 'spec');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => ({ name: `spec/${name}`, path: name, content: readFileSync(join(dir, name), 'utf8') }));
}

export function namedTexts(): NamedText[] {
  return [...specChapters(), ...AWKWARD];
}

export function namedSpecs(): Array<{ name: string; files: NamedText[] }> {
  return [
    { name: 'spec', files: specChapters() },
    { name: 'awkward chapters', files: AWKWARD },
    { name: 'chapters of the old tests', files: TEST_FILES },
    {
      name: 'two chapters with one key',
      files: [
        { name: 'first', path: 'intro.MD', content: '# Top\n\n## Only here\n\n### Deep\n\n## Shared\n\n[[target#t]]\n\n## Last\n\n[[target#t]]' },
        { name: 'second', path: 'intro.md', content: 'Lead.\n\n# Shared\n\n## Deep\n\n[[#only-here]] [[intro#shared]]\n\n# Shared too\n\n[[target#t]]\n' },
        { name: 'third', path: 'intro.Md', content: '# Shared\n\n[[target#t]]' },
        { name: 'target', path: 'target.md', content: '# T' },
      ],
    },
    { name: 'nothing', files: [] },
  ];
}

interface Node {
  type?: string;
  [key: string]: unknown;
}

function constantText(node: Node | null | undefined): string | null {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && (node.expressions as Node[]).length === 0) {
    return (node.quasis as Array<{ value: { cooked: string } }>)[0].value.cooked;
  }
  if (node?.type !== 'CallExpression') return null;
  const callee = node.callee as Node;
  const receiver = callee.object as Node | undefined;
  if (callee.type !== 'MemberExpression' || (callee.property as Node).name !== 'join' || receiver?.type !== 'ArrayExpression') return null;
  const parts = (receiver.elements as Node[]).map(constantText);
  const separator = constantText((node.arguments as Node[])[0]);
  return separator === null || parts.includes(null) ? null : parts.join(separator);
}

function collect(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, found);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const text = constantText(value as Node);
  if (text !== null) found.add(text);
  for (const child of Object.values(value)) collect(child, found);
}

export function testTexts(): string[] {
  const found = new Set<string>();
  for (const area of ['core', 'regressions', 'invariants']) {
    const dir = join(ROOT, 'src/test', area);
    for (const name of readdirSync(dir).sort()) {
      const source = readFileSync(join(dir, name), 'utf8');
      if (!/parseChapter|buildWorkspace|slugify|chapterContents|specFromPlans/.test(source)) continue;
      collect(parseSync(name, source).program, found);
    }
  }
  return [...found].filter((text) => !/\p{Surrogate}/u.test(text) && !text.startsWith('../'));
}
