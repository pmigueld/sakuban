// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { compare, inspect, strip } from '../../scripts/comments.mjs';

const found = (path: string, text: string) => inspect(path, text)!.comments.map((comment) => comment.text);

describe('finding comments', () => {
  it('reads TypeScript with a parser, so strings, regular expressions and JSX text are not comments', () => {
    const text = [
      'const s = "策盤 → // not";',
      'const re = /\\/\\/x/; // yes',
      'const el = <a href="http://x//y">see // here</a>;',
      '/** doc */',
      'export const n = 1;',
    ].join('\n');
    expect(found('a.tsx', text)).toEqual(['// yes', '/** doc */']);
  });

  it('keeps directives the tools act on', () => {
    const text = '// @vitest-environment node\n/// <reference types="vite/client" />\n// @ts-expect-error\nconst a: number = "";\n';
    expect(found('a.ts', text)).toEqual([]);
  });

  it('ignores a shebang', () => {
    expect(found('a.mjs', '#!/usr/bin/env node\nconsole.log(1);\n')).toEqual([]);
  });

  it('tells Rust lifetimes, characters and raw strings from comments', () => {
    const text = "//! crate\nfn f<'a>(s: &'a str) -> char { let _ = r#\"// no\"#; let q = '\"'; /* nested /* inner */ done */ '/' }\n";
    expect(found('a.rs', text)).toEqual(['//! crate', '/* nested /* inner */ done */']);
  });

  it('skips strings in CSS and TOML', () => {
    expect(found('a.css', '.a { background: url("/*x*/"); } /* yes */')).toEqual(['/* yes */']);
    expect(found('a.toml', 'b = "#x" # yes\n')).toEqual(['# yes']);
  });

  it('counts the lines a comment takes and the lines that hold nothing else', () => {
    const report = inspect('a.ts', '/**\n * two\n */\nconst a = 1; // three\n')!;
    expect([report.lines, report.wholeLines]).toEqual([4, 3]);
  });
});

describe('removing comments', () => {
  it('drops whole lines, trailing comments, and the blank line a header leaves', () => {
    const text = '// header\n\nimport x from "y";\n\n/** doc */\nexport const a = x; // why\n';
    expect(strip('a.ts', text)).toBe('import x from "y";\n\nexport const a = x;\n');
  });

  it('closes an empty block and leaves no doubled blank lines', () => {
    const text = 'try {\n  x();\n} catch {\n  // Already gone.\n}\n\n// note\n\nconst b = 2;\n';
    expect(strip('a.ts', text)).toBe('try {\n  x();\n} catch {}\n\nconst b = 2;\n');
  });

  it('removes a JSX comment with its braces, and leaves an empty object literal alone', () => {
    const text = 'const o = { /* empty */ };\nconst el = (\n  <div>\n    {/* a note */}\n    <b />\n  </div>\n);\n';
    expect(strip('a.tsx', text)).toBe('const o = { };\nconst el = (\n  <div>\n    <b />\n  </div>\n);\n');
  });

  it('keeps a comment in the middle of code from gluing the code together', () => {
    expect(strip('a.ts', 'foo(/* inline */ 1);\n')).toBe('foo(1);\n');
  });

  it('removes Rust doc comments and CSS annotations', () => {
    expect(strip('a.rs', '//! crate\n//!\n\nuse std::fmt;\n/// doc\nfn f() {}\n')).toBe('use std::fmt;\nfn f() {}\n');
    expect(strip('a.css', ':root {\n  /* section */\n  --a: #fff; /* crust */\n}\n')).toBe(':root {\n  --a: #fff;\n}\n');
  });

  it('keeps directives', () => {
    const text = '// @vitest-environment node\n// prose\nimport x from "y";\n';
    expect(strip('a.ts', text)).toBe('// @vitest-environment node\nimport x from "y";\n');
  });
});

describe('the ratchet', () => {
  const report = (lines: number) => ({ comments: [], lines, wholeLines: lines });

  it('fails a file that gains comment lines, including one it has never seen', () => {
    const { worse } = compare({ 'a.ts': report(3), 'new.ts': report(1) }, { 'a.ts': 2 });
    expect(worse).toEqual([
      { file: 'a.ts', allowed: 2, now: 3 },
      { file: 'new.ts', allowed: 0, now: 1 },
    ]);
  });

  it('notices a file that lost comments, so the ratchet can tighten', () => {
    const { worse, better } = compare({ 'a.ts': report(1) }, { 'a.ts': 2, 'gone.ts': 4 });
    expect(worse).toEqual([]);
    expect(better).toEqual([
      { file: 'a.ts', allowed: 2, now: 1 },
      { file: 'gone.ts', allowed: 4, now: 0 },
    ]);
  });
});
