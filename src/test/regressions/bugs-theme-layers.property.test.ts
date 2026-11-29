import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, test } from 'bun:test';

import { read, withoutComments } from '../styles/looks';

const styles = join(import.meta.dirname, '../../styles');

const LAYERS = ['ui-sdk', 'theme', 'base', 'components', 'looks', 'utilities'];

interface Rule {
  selector: string;
  body: string;
  layers: string[];
}

function rulesIn(css: string, layers: string[] = []): Rule[] {
  const out: Rule[] = [];
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf('{', at);
    if (open === -1) break;
    const prelude = css.slice(at, open).trim();
    let depth = 1;
    let end = open + 1;
    while (end < css.length && depth > 0) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') depth -= 1;
      end += 1;
    }
    const body = css.slice(open + 1, end - 1);
    const named = /^@layer\s+([\w-]+)\s*$/.exec(prelude);
    if (named) out.push(...rulesIn(body, [...layers, named[1]]));
    else if (prelude.startsWith('@')) out.push(...rulesIn(body, layers));
    else out.push({ selector: prelude, body, layers });
    at = end;
  }
  return out;
}

const setsText = (body: string) => /(?:^|;)\s*color\s*:/.test(body);

const rank = (layers: string[]): number => {
  if (layers.length === 0) return Number.POSITIVE_INFINITY;
  const innermost = layers[layers.length - 1];
  const found = LAYERS.indexOf(innermost);
  return found === -1 ? Number.POSITIVE_INFINITY : found;
};

const componentFiles = ['kit', 'features']
  .filter((dir) => existsSync(join(styles, dir)))
  .flatMap((dir) =>
    readdirSync(join(styles, dir))
      .filter((name) => name.endsWith('.css'))
      .map((name) => `${dir}/${name}`)
  );

const scopeRules = rulesIn(withoutComments(read('base.css'))).filter(
  (rule) => /^\.(on-chrome|on-page)$/.test(rule.selector.trim()) && setsText(rule.body)
);

describe("let a component's own colour win over the ink scopes (96944c4)", () => {
  test('the header and the page scopes are in a layer below every component, whichever rule a component sets', () => {
    expect(scopeRules.length).toBe(2);
    fc.assert(
      fc.property(fc.constantFrom(...componentFiles), (file) => {
        for (const rule of rulesIn(withoutComments(read(file))).filter((entry) => setsText(entry.body))) {
          for (const scope of scopeRules) {
            expect(
              rank(rule.layers),
              `${file}: ${rule.selector} must show over ${scope.selector}`
            ).toBeGreaterThan(rank(scope.layers));
          }
        }
      }),
      { numRuns: componentFiles.length * 20 }
    );
  });
});
