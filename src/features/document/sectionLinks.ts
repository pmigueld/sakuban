import type { Section } from '../../core';

interface LinkQuery {
  start: number;
  text: string;
}

export function linkQueryAt(value: string, caret: number): LinkQuery | null {
  const before = value.slice(0, caret);
  const start = before.lastIndexOf('[[');
  if (start === -1) return null;
  const text = before.slice(start + 2);
  if (/[\]\n|]/.test(text)) return null;
  return { start, text };
}

export function matchSections(sections: Section[], query: string, limit = 8): Section[] {
  const q = query.trim().toLowerCase();
  if (!q) return sections.slice(0, limit);
  const scored: Array<[score: number, section: Section]> = [];
  for (const section of sections) {
    const title = section.title.toLowerCase();
    const score = title.startsWith(q) ? 0 : title.includes(q) ? 1 : section.id.toLowerCase().includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, section]);
  }
  return scored
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(([, section]) => section);
}
