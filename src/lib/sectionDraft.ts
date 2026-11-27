import { parseHeadingLine } from '../core';

export interface SectionDraft {
  title: string;
  body: string;
}

export interface OpenedSection {
  level: number;
  gap: number;
  draft: SectionDraft;
}

function bodyText(body: string): string {
  return body.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
}

export function openSection(source: string): OpenedSection {
  const [first = '', ...rest] = source.split(/\r?\n/);
  const heading = parseHeadingLine(first);
  let gap = 0;
  while (gap < rest.length && rest[gap].trim() === '') gap += 1;
  const body = rest.slice(gap).join('\n');
  return {
    level: heading?.level ?? 1,
    gap: body ? gap : 1,
    draft: { title: heading?.title ?? first.trim(), body },
  };
}

export function titleText(title: string): string {
  return title
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function draftSource(opened: OpenedSection, draft: SectionDraft): string {
  const head = `${'#'.repeat(opened.level)} ${titleText(draft.title)}`;
  const body = bodyText(draft.body);
  return body ? `${head}\n${'\n'.repeat(opened.gap)}${body}` : head;
}

export function firstChapterSource(draft: SectionDraft): string {
  const body = bodyText(draft.body);
  return `# ${titleText(draft.title)}\n${body ? `\n${body}\n` : ''}`;
}
