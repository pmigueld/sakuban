import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEPT = /[\p{L}\p{N}]/u;
const SEPARATOR = /[\s_-]/;
const HIGHEST_COMBINING_CLASS = '\u0345';
const OUT = join(import.meta.dir, '../../crates/sakuban-core/src/slug_letters.rs');

const isSurrogate = (code: number) => code >= 0xd800 && code <= 0xdfff;
const isHangulSyllable = (code: number) => code >= 0xac00 && code <= 0xd7a3;

function keptPart(char: string): string {
  let out = '';
  for (const part of char.normalize('NFKD')) {
    if (!SEPARATOR.test(part) && !KEPT.test(part)) continue;
    if (!`${HIGHEST_COMBINING_CLASS}${part}`.normalize('NFKD').startsWith(HIGHEST_COMBINING_CLASS)) {
      throw new Error(`${part} is kept and moves past a combining mark`);
    }
    out += SEPARATOR.test(part) ? '-' : part;
  }
  return out;
}

function escaped(text: string, quote: string): string {
  return [...text]
    .map((char) => {
      if (char === quote || char === '\\') return `\\${char}`;
      return KEPT.test(char) || /^[!-~]$/.test(char) ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`;
    })
    .join('');
}

function packed(items: string[]): string {
  const rows: string[] = [];
  let row = '   ';
  for (const item of items) {
    if (row.length + item.length > 150) {
      rows.push(row);
      row = '   ';
    }
    row += ` ${item},`;
  }
  return [...rows, row].join('\n');
}

const folds: string[] = [];
const ranges: Array<[number, number]> = [];

for (let code = 0x80; code <= 0x10ffff; code++) {
  if (isSurrogate(code) || isHangulSyllable(code)) continue;
  const char = String.fromCodePoint(code);
  const kept = keptPart(char);
  if (KEPT.test(char)) {
    const last = ranges.at(-1);
    if (last && last[1] === code - 1) last[1] = code;
    else ranges.push([code, code]);
  }
  const plain = SEPARATOR.test(char) ? '-' : KEPT.test(char) ? char : '';
  if (kept !== plain) folds.push(`('${escaped(char, "'")}', "${escaped(kept, '"')}")`);
}

const letters = ranges.map(([from, to]) => `('${escaped(String.fromCodePoint(from), "'")}', '${escaped(String.fromCodePoint(to), "'")}')`);

writeFileSync(
  OUT,
  [
    '#[rustfmt::skip]',
    'pub static FOLDS: &[(char, &str)] = &[',
    packed(folds),
    '];',
    '',
    '#[rustfmt::skip]',
    'pub static LETTERS: &[(char, char)] = &[',
    packed(letters),
    '];',
    '',
  ].join('\n')
);

console.log(`${folds.length} folds, ${letters.length} letter ranges`);
