#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { parseSync } from 'oxc-parser';

const root = resolve(import.meta.dir, '..');
export const RATCHET_FILE = join(root, 'scripts', 'comment-ratchet.json');

const SCRIPT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const MARKUP = new Set(['.html', '.plist', '.xml']);

const DIRECTIVES = [
  /^\/ <reference\s/,
  /^\s*@ts-(expect-error|ignore|nocheck|check)\b/,
  /^\s*@vite-ignore\s*$/,
  /^\s*[#@]__(PURE|NO_SIDE_EFFECTS)__\s*$/,
];

export interface FoundComment {
  line: number;
  endLine: number;
  ownLines: boolean;
  text: string;
}

export interface FileReport {
  comments: FoundComment[];
  lines: number;
  wholeLines: number;
}

export interface RatchetChange {
  file: string;
  allowed: number;
  now: number;
}

export interface SourceComment {
  start: number;
  end: number;
  body: string;
  holder?: [number, number];
}

export function isDirective(body: string): boolean {
  return DIRECTIVES.some((pattern) => pattern.test(body));
}

interface AstRecord {
  type?: string;
  start?: number;
  end?: number;
  expression?: { type?: string } | null;
  [key: string]: unknown;
}

function scriptComments(path: string, text: string): SourceComment[] {
  const result = parseSync(path, text);
  if (result.errors.some((error) => error.severity === 'Error')) {
    throw new Error(`${path} does not parse: ${result.errors[0].message}`);
  }
  const containers: Array<{ start: number; end: number }> = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as AstRecord;
    if (record.type === 'JSXExpressionContainer' && record.expression?.type === 'JSXEmptyExpression') {
      containers.push({ start: record.start ?? 0, end: record.end ?? 0 });
    }
    for (const key of Object.keys(record)) if (key !== 'parent') visit(record[key]);
  };
  if (/\.[jt]sx$/.test(path)) visit(result.program as unknown);
  return result.comments
    .filter(({ start }) => !text.startsWith('#!', start))
    .map(({ start, end, value }) => {
      const holder = containers.find((node) => node.start <= start && end <= node.end);
      return { start, end, body: value, ...(holder ? { holder: [holder.start, holder.end] as [number, number] } : {}) };
    });
}

function cssComments(text: string): SourceComment[] {
  const found: SourceComment[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close === -1 ? text.length : close + 2;
      found.push({ start: i, end, body: text.slice(i + 2, close === -1 ? end : close) });
      i = end - 1;
    }
  }
  return found;
}

const IDENT = /[A-Za-z0-9_]/;

function rustComments(text: string): SourceComment[] {
  const found: SourceComment[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
      found.push({ start: i, end, body: text.slice(i + 2, end) });
      i = end;
    } else if (c === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') (depth++, (j += 2));
        else if (text[j] === '*' && text[j + 1] === '/') (depth--, (j += 2));
        else j++;
      }
      found.push({ start: i, end: j, body: text.slice(i + 2, depth === 0 ? j - 2 : j) });
      i = j;
    } else if (IDENT.test(c) && (i === 0 || !IDENT.test(text[i - 1]))) {
      const raw = /^(?:r|br|cr)(#*)"/.exec(text.slice(i, i + 260));
      if (raw) {
        const close = `"${raw[1]}`;
        const end = text.indexOf(close, i + raw[0].length);
        i = end === -1 ? text.length : end + close.length;
      } else {
        while (i < text.length && IDENT.test(text[i])) i++;
      }
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      i++;
    } else if (c === "'") {
      if (next === '\\') {
        const end = text.indexOf("'", i + 3);
        i = end === -1 ? text.length : end + 1;
      } else {
        const width = (text.codePointAt(i + 1) ?? 0) > 0xffff ? 2 : 1;
        i += text[i + 1 + width] === "'" ? 2 + width : 1;
      }
    } else {
      i++;
    }
  }
  return found;
}

function markupComments(text: string): SourceComment[] {
  const found: SourceComment[] = [];
  for (let i = text.indexOf('<!--'); i !== -1; i = text.indexOf('<!--', i + 4)) {
    const close = text.indexOf('-->', i + 4);
    const end = close === -1 ? text.length : close + 3;
    found.push({ start: i, end, body: text.slice(i + 4, close === -1 ? end : close) });
    i = end - 4;
  }
  return found;
}

function tomlComments(text: string): SourceComment[] {
  const found: SourceComment[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    let quote: string | null = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === '\\' && quote === '"') i++;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '#') {
        found.push({ start: offset + i, end: offset + line.length, body: line.slice(i + 1) });
        break;
      }
    }
    offset += line.length + 1;
  }
  return found;
}

export function commentsIn(path: string, text: string): SourceComment[] | null {
  const ext = extname(path);
  if (SCRIPT.has(ext)) return scriptComments(path, text);
  if (ext === '.css') return cssComments(text);
  if (ext === '.rs') return rustComments(text);
  if (ext === '.toml') return tomlComments(text);
  if (MARKUP.has(ext)) return markupComments(text);
  return null;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function inspect(path: string, text: string): FileReport | null {
  const comments = commentsIn(path, text);
  if (!comments) return null;
  const starts = lineStarts(text);
  const lines = text.split('\n');
  const prose: FoundComment[] = [];
  for (const comment of comments) {
    if (isDirective(comment.body)) continue;
    const first = lineOf(starts, comment.start);
    const last = lineOf(starts, Math.max(comment.start, comment.end - 1));
    const before = lines[first].slice(0, comment.start - starts[first]);
    const after = text.slice(comment.end, starts[last + 1] === undefined ? text.length : starts[last + 1] - 1);
    prose.push({
      line: first + 1,
      endLine: last + 1,
      ownLines: before.trim() === '' && after.trim() === '',
      text: text.slice(comment.start, comment.end),
    });
  }
  const touched = new Set<number>();
  const whole = new Set<number>();
  for (const comment of prose) {
    for (let line = comment.line; line <= comment.endLine; line++) {
      touched.add(line);
      if (comment.ownLines) whole.add(line);
    }
  }
  return { comments: prose, lines: touched.size, wholeLines: whole.size };
}

function lineBounds(text: string, start: number, end: number): { from: number; to: number } {
  const from = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const newline = text.indexOf('\n', end);
  return { from, to: newline === -1 ? text.length : newline };
}

function lineAt(text: string, position: number): { from: number; to: number; text: string } {
  const { from, to } = lineBounds(text, position, position);
  return { from, to, text: text.slice(from, to) };
}

function removeLine(text: string, line: { from: number; to: number }): string {
  return text.slice(0, line.from) + text.slice(Math.min(text.length, line.to + 1));
}

function tidyAround(text: string, at: number): string {
  if (at === 0) {
    let rest = text;
    while (rest.length > 0 && lineAt(rest, 0).text.trim() === '' && rest.includes('\n')) rest = removeLine(rest, lineAt(rest, 0));
    return rest;
  }
  if (at >= text.length) return text;
  const next = lineAt(text, at);
  const previous = lineAt(text, at - 1);
  const nextBlank = next.text.trim() === '';
  const previousBlank = previous.text.trim() === '';
  if (previousBlank && nextBlank) return removeLine(text, next);
  if (previousBlank && /^[}\])]/.test(next.text.trim())) return removeLine(text, previous);
  if (/[{[(]$/.test(previous.text.trimEnd()) && nextBlank) return removeLine(text, next);
  if (previous.text.trimEnd().endsWith('{') && next.text.trim().startsWith('}')) {
    return text.slice(0, previous.from + previous.text.trimEnd().length) + next.text.trim() + text.slice(next.to);
  }
  return text;
}

export function strip(path: string, text: string): string {
  const comments = commentsIn(path, text);
  if (!comments) return text;
  let out = text;
  for (const comment of [...comments].reverse()) {
    if (isDirective(comment.body)) continue;
    const holder = comment.holder;
    const holderEmpty =
      holder !== undefined && comments.filter((other) => other.holder?.[0] === holder[0]).every((other) => !isDirective(other.body));
    if (holderEmpty && holder !== undefined && comment !== comments.find((other) => other.holder?.[0] === holder[0])) continue;
    const [start, end] = holderEmpty && holder !== undefined ? holder : [comment.start, comment.end];
    const { from, to } = lineBounds(out, start, end);
    const before = out.slice(from, start);
    const after = out.slice(end, to);
    if (before.trim() === '' && after.trim() === '') {
      out = tidyAround(out.slice(0, from) + out.slice(Math.min(out.length, to + 1)), from);
    } else if (after.trim() === '') {
      out = out.slice(0, from + before.trimEnd().length) + out.slice(end);
    } else {
      const gap = /[\s([{]$/.test(before) ? after.length - after.trimStart().length : 0;
      out = out.slice(0, start) + out.slice(end + gap);
    }
  }
  return out;
}

function trackedFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  return out.split('\0').filter((file) => file && existsSync(join(root, file)));
}

export function survey(files: string[] = trackedFiles()): Record<string, FileReport> {
  const report: Record<string, FileReport> = {};
  for (const file of files) {
    if (commentsIn(file, '') === null) continue;
    const found = inspect(file, readFileSync(join(root, file), 'utf8'));
    if (found && found.comments.length > 0) report[file] = found;
  }
  return report;
}

function readRatchet(): Record<string, number> {
  return existsSync(RATCHET_FILE) ? (JSON.parse(readFileSync(RATCHET_FILE, 'utf8')) as Record<string, number>) : {};
}

function writeRatchet(counts: Record<string, number>): void {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(RATCHET_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
}

export function compare(
  report: Record<string, FileReport>,
  ratchet: Record<string, number>
): { worse: RatchetChange[]; better: RatchetChange[] } {
  const worse: RatchetChange[] = [];
  const better: RatchetChange[] = [];
  for (const [file, found] of Object.entries(report)) {
    const allowed = ratchet[file] ?? 0;
    if (found.lines > allowed) worse.push({ file, allowed, now: found.lines });
    else if (found.lines < allowed) better.push({ file, allowed, now: found.lines });
  }
  for (const [file, allowed] of Object.entries(ratchet)) {
    if (!report[file]) better.push({ file, allowed, now: 0 });
  }
  return { worse, better };
}

function printComments(file: string, found: FileReport): void {
  for (const comment of found.comments) {
    const where = comment.line === comment.endLine ? `${comment.line}` : `${comment.line}-${comment.endLine}`;
    console.log(`${file}:${where}`);
    for (const line of comment.text.split('\n')) console.log(`    ${line.trim()}`);
  }
}

function main(args: string[]): number {
  const paths = args.filter((arg) => !arg.startsWith('--'));
  const scope = (file: string): boolean =>
    paths.length === 0 || paths.some((path) => ['.', './'].includes(path) || file === path || file.startsWith(path.replace(/\/?$/, '/')));
  const files = trackedFiles().filter(scope);
  const report = survey(files);

  if (args.includes('--strip')) {
    if (paths.length === 0) {
      console.error('Name the files or folders whose comments should go, or `.` for all of them.');
      return 1;
    }
    for (const file of Object.keys(report)) {
      const text = readFileSync(join(root, file), 'utf8');
      const stripped = strip(file, text);
      if (stripped !== text) writeFileSync(join(root, file), stripped);
    }
    console.log(`Removed the comments of ${Object.keys(report).length} files. Check them, then run with --update.`);
    return 0;
  }

  if (args.includes('--list')) {
    for (const [file, found] of Object.entries(report)) printComments(file, found);
    return 0;
  }

  if (args.includes('--count')) {
    const reports = Object.values(report);
    const sum = (key: 'lines' | 'wholeLines'): number => reports.reduce((total, found) => total + found[key], 0);
    console.log(`${reports.length} files, ${reports.reduce((total, found) => total + found.comments.length, 0)} comments`);
    console.log(`${sum('lines')} lines carry a comment; ${sum('wholeLines')} of them hold nothing else`);
    return 0;
  }

  const ratchet = readRatchet();
  const { worse, better } = compare(report, ratchet);

  if (args.includes('--update')) {
    if (worse.length > 0 && existsSync(RATCHET_FILE)) {
      console.error('The ratchet only tightens. These files have more comment lines than it allows:');
      for (const { file, allowed, now } of worse) console.error(`  ${file}: ${allowed} -> ${now}`);
      return 1;
    }
    const existed = existsSync(RATCHET_FILE);
    writeRatchet(Object.fromEntries(Object.entries(report).map(([file, found]) => [file, found.lines])));
    console.log(existed ? `Ratchet tightened for ${better.length} file${better.length === 1 ? '' : 's'}.` : 'Ratchet written.');
    return 0;
  }

  if (worse.length > 0) {
    console.error('Comments are not allowed. Put the reason in a test name, a type or a better name;');
    console.error('put a design decision in docs/adr/. These files gained comment lines:\n');
    for (const { file, allowed, now } of worse) {
      console.error(`${file}: ${now} comment lines, ${allowed} allowed`);
      printComments(file, report[file]);
    }
    return 1;
  }
  if (better.length > 0) {
    console.error('Comments were removed, so the ratchet must tighten. Run `bun run lint:comments --update` and commit');
    console.error(`scripts/comment-ratchet.json. Files: ${better.map(({ file }) => file).join(', ')}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.path) {
  process.exitCode = main(process.argv.slice(2));
}
