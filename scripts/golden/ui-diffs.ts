import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseUnifiedDiff, wordChanges } from '../../src/features/runs/DiffView';

const OUT = join(import.meta.dir, '../../crates/sakuban-ui/tests/compare/diffs.json');

const PATCHES: Record<string, string> = {
  empty: '',
  'one file, a binary file and git bookkeeping': [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,3 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    ' export { a, b };',
    '\\ No newline at end of file',
    'diff --git a/logo.png b/logo.png',
    'new file mode 100644',
    'Binary files /dev/null and b/logo.png differ',
    '',
  ].join('\n'),
  'lines that look like headers': ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '--- not a header', '+++ not a header either'].join('\n'),
  'a rename with a change': [
    'diff --git a/old name.md b/new name.md',
    'similarity index 90%',
    'rename from old name.md',
    'rename to new name.md',
    'index 1..2 100644',
    '--- a/old name.md',
    '+++ b/new name.md',
    '@@ -1,2 +1,2 @@ # Title',
    ' # Title',
    '-one',
    '+two',
  ].join('\n'),
  'a deleted file': ['diff --git a/x b/x', 'deleted file mode 100644', '--- a/x', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone', ''].join('\n'),
  'a quoted path': ['diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"', '@@ -1 +1 @@', '-a', '+b'].join('\n'),
  'a path that holds the separator': ['diff --git a/x b/y.md b/x b/y.md', '@@ -1 +1 @@', '-a', '+b'].join('\n'),
  'empty lines in and between hunks': ['diff --git a/x b/x', '@@ -1,3 +1,3 @@', ' ', '-', '+', '', '@@ -9 +9 @@', ' kept'].join('\n'),
  'text before any file': ['warning: something', '@@ -1 +1 @@', '+added'].join('\n'),
};

const TEXTS: Array<[string, string]> = [
  ['', ''],
  ['', 'All of it is new.'],
  ['All of it is gone.', ''],
  ['Surrounding spaces in the name are removed.', 'Surrounding spaces in the name are removed. A name longer than 20 characters is cut.'],
  ['returns Hello', 'returns Goodbye'],
  ['# Title\n\nOne two  three.\n', '# Title\n\nOne  two three four.\n\n- a list\n'],
  ['a b c a b c', 'c b a c b a'],
  ['don’t, can’t; won’t', 'don’t — can; won’t!'],
  ['Straße naïve façade', 'Strasse naïve facade'],
  ['日本語のテキスト', '日本語テキストです'],
  ['one\ttwo\r\nthree\u00a0four', 'one two\nthree four'],
  ['👩‍👩‍👧 family', '👨‍👩‍👧 family'],
  ['`code` and [[link|label]]', '`other code` and [[link#part|label]]'],
];

let seed = 20261226;
function below(limit: number): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % limit;
}

const WORDS = ['run', 'a', 'the', 'branch', ' ', '  ', '\n', '\n\n', ',', '.', '(', ')', 'é', '×', 'x1', '_', '-', '日', '👍'];
const words = (most: number) => Array.from({ length: below(most) }, () => WORDS[below(WORDS.length)]).join(below(2) === 0 ? ' ' : '');
for (let round = 0; round < 400; round++) {
  const before = words(14);
  const cut = below(before.length + 1);
  TEXTS.push([before, below(3) === 0 ? words(14) : before.slice(0, cut) + words(5) + before.slice(Math.min(before.length, cut + below(6)))]);
}

const wellFormed = TEXTS.filter(([before, after]) => before.isWellFormed() && after.isWellFormed());
const golden = {
  patches: Object.entries(PATCHES).map(([name, patch]) => ({ name, patch, lines: parseUnifiedDiff(patch).map((line) => [line.kind, line.text]) })),
  words: wellFormed.map(([before, after]) => ({ before, after, changes: wordChanges(before, after).map((change) => [change.kind, change.text]) })),
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(golden, null, 1)}\n`);
console.log(`${golden.patches.length} patches, ${golden.words.length} pairs of texts`);
