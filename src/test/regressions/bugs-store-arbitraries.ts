import fc from 'fast-check';
import type { SpecFileData } from '../../core';
import { hashText } from '../../core';

export function file(path: string, content: string): SpecFileData {
  return { path, content, hash: hashText(content), mtimeMs: 0 };
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export const TITLES = ['One', 'Two', 'Three', 'Terms', 'Usage', 'Notes', 'Runs', 'Engine', 'Limits', 'Agents'];

const BODY_LINES = ['text', 'more text', '```', '```js', 'code', '<!-- note -->', '', '  indented', '~~~', '<!--'];

export interface BlockSpec {
  level: number;
  title: string;
  lines: string[];
  marker: boolean;
}

export const blockSpec = fc.record({
  level: fc.integer({ min: 1, max: 3 }),
  title: fc.constantFrom(...TITLES),
  lines: fc.array(fc.constantFrom(...BODY_LINES), { maxLength: 3 }),
  marker: fc.boolean(),
});

export function chapterText(blocks: BlockSpec[]): string {
  return blocks
    .flatMap((block, index) => [
      `${'#'.repeat(block.level)} ${block.title}${block.marker ? ` <!-- section:id="s${index}" -->` : ''}`,
      ...block.lines,
    ])
    .join('\n');
}

export const chapterSources = fc.array(blockSpec, { minLength: 1, maxLength: 5 }).map(chapterText);

export const STATUSES = ['ready', 'done', 'blocked'] as const;
