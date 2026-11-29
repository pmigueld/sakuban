import fc from 'fast-check';
import { Chapter, SpecFileData, hashText, parseChapter } from '../../core';

export const PARSE_LINES = [
  '# A',
  '## A',
  '## B <!-- section:id="a" -->',
  '### C',
  '#### D',
  '```',
  '~~~',
  '',
  'text',
  'See [[#a]]',
] as const;

export const EDIT_LINES = ['# A', '## A', '## B <!-- section:id="b" -->', '### C', '', 'text', '```', 'See [[#a]]'] as const;

export const PARSE_FORM_LINES = [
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
] as const;

export const parseFormLinesArbitrary = fc.array(fc.constantFrom(...PARSE_FORM_LINES), { maxLength: 6 });

export function chapterContents(alphabet: readonly string[], maxLines: number): string[] {
  const contents = [''];
  let frontier: string[][] = [[]];
  for (let length = 1; length <= maxLines; length += 1) {
    const next: string[][] = [];
    for (const prefix of frontier) {
      for (const line of alphabet) next.push([...prefix, line]);
    }
    contents.push(...next.map((lines) => lines.join('\n')));
    frontier = next;
  }
  return contents;
}

export function crlf(content: string): string {
  return content.replace(/\n/g, '\r\n');
}

export function fileData(path: string, content: string): SpecFileData {
  return { path, content, hash: hashText(content), mtimeMs: 0 };
}

export function parseContent(content: string, path = 'doc.md'): Chapter {
  return parseChapter({ path, content });
}

export interface SectionPlan {
  level: number;
  pinned: boolean;
  links: number[];
}

export interface ChapterPlan {
  titled: boolean;
  pinned: boolean;
  parentSeed: number | null;
  sections: SectionPlan[];
}

export const chapterPlanArbitrary: fc.Arbitrary<ChapterPlan> = fc.record({
  titled: fc.boolean(),
  pinned: fc.boolean(),
  parentSeed: fc.option(fc.nat({ max: 1000003 }), { nil: null }),
  sections: fc.array(
    fc.record({
      level: fc.integer({ min: 1, max: 4 }),
      pinned: fc.boolean(),
      links: fc.array(fc.nat({ max: 1000003 }), { maxLength: 2 }),
    }),
    { minLength: 1, maxLength: 4 }
  ),
});

export const specPlansArbitrary: fc.Arbitrary<ChapterPlan[]> = fc.array(chapterPlanArbitrary, {
  minLength: 1,
  maxLength: 3,
});

const chapterKeys = (plans: readonly ChapterPlan[]): string[] =>
  plans.map((_, index) => `${String(index + 1).padStart(2, '0')}-chapter${index + 1}`);

const sectionIds = (plan: ChapterPlan, chapter: number): string[] => plan.sections.map((_, index) => `s${chapter}-${index}`);

const sectionTitle = (key: string, id: string): string => `Section ${key} ${id}`;

function linkText(seed: number, keys: readonly string[], refs: readonly string[]): string {
  const ref = refs[seed % refs.length];
  const [chapterKey, id] = ref.split('#');
  switch (seed % 5) {
    case 0:
      return `[[${chapterKey}#${id}]]`;
    case 1:
      return `[[#${id}]]`;
    case 2:
      return `[[${keys[seed % keys.length]}]]`;
    case 3:
      return `[[${chapterKey}#${sectionTitle(chapterKey, id)}|the title form]]`;
    default:
      return `[[nowhere#missing]]`;
  }
}

export function specFromPlans(plans: readonly ChapterPlan[]): SpecFileData[] {
  const keys = chapterKeys(plans);
  const ids = plans.map((plan, chapter) => sectionIds(plan, chapter));
  const refs = plans.flatMap((plan, chapter) => plan.sections.map((_, section) => `${keys[chapter]}#${ids[chapter][section]}`));
  return plans.map((plan, chapter) => {
    const key = keys[chapter];
    const frontmatter: string[] = [];
    if (plan.titled) frontmatter.push(`title: Chapter ${chapter + 1}`);
    if (plan.pinned) frontmatter.push('context: always');
    if (plan.parentSeed !== null) frontmatter.push(`parent: "[[${refs[plan.parentSeed % refs.length]}]]"`);
    const lines: string[] = [];
    if (frontmatter.length > 0) lines.push('---', ...frontmatter, '---', '');
    lines.push(`Opening passage of ${key}.`, '');
    plan.sections.forEach((section, index) => {
      const id = ids[chapter][index];
      const attributes = [`id="${id}"`];
      if (section.pinned) attributes.push('context="always"');
      lines.push(`${'#'.repeat(section.level)} ${sectionTitle(key, id)} <!-- section:${attributes.join(' ')} -->`, '');
      lines.push(`Body ${key} ${id}`, '', `token-${chapter}-${index}`);
      if (section.links.length > 0) lines.push('', section.links.map((seed) => linkText(seed, keys, refs)).join(' '));
      lines.push('');
    });
    return fileData(`${key}.md`, `${lines.join('\n').trimEnd()}\n`);
  });
}

export function withLineEndings(files: readonly SpecFileData[], eol: '\n' | '\r\n'): SpecFileData[] {
  if (eol === '\n') return [...files];
  return files.map((file) => fileData(file.path, crlf(file.content)));
}
