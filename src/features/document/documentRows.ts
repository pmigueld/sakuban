import type { SpecWorkspace } from '../../core';

export type DocumentRow =
  | { kind: 'rule'; key: string; chapterKey: string; first: boolean }
  | { kind: 'preamble'; key: string; chapterKey: string; text: string }
  | { kind: 'section'; key: string; chapterKey: string; ref: string }
  | { kind: 'empty'; key: string; chapterKey: string }
  | { kind: 'raw'; key: string; chapterKey: string };

export interface ChapterRows {
  key: string;
  first: number;
  last: number;
}

export interface DocumentRowModel {
  rows: DocumentRow[];
  chapters: ChapterRows[];
  sectionIndex: Map<string, number>;
  rowIndex: Map<string, number>;
  rawIndex: number | null;
}

export function buildDocumentRows(spec: SpecWorkspace, readOnly: boolean, rawChapterKey: string | null): DocumentRowModel {
  const rows: DocumentRow[] = [];
  const chapters: ChapterRows[] = [];
  const sectionIndex = new Map<string, number>();
  const rowIndex = new Map<string, number>();
  let rawIndex: number | null = null;
  const push = (row: DocumentRow): void => {
    rowIndex.set(row.key, rows.length);
    rows.push(row);
  };
  const raw = readOnly ? null : rawChapterKey;

  for (const chapter of spec.chapters) {
    const first = rows.length;
    push({ kind: 'rule', key: `rule:${chapter.key}`, chapterKey: chapter.key, first: chapters.length === 0 });
    if (raw !== null && chapter.key === raw) {
      rawIndex = rows.length;
      push({ kind: 'raw', key: `raw:${chapter.key}`, chapterKey: chapter.key });
    } else {
      if (chapter.preamble) {
        push({ kind: 'preamble', key: `preamble:${chapter.key}`, chapterKey: chapter.key, text: chapter.preamble });
      }
      for (const section of chapter.sections) {
        sectionIndex.set(section.ref, rows.length);
        push({ kind: 'section', key: `section:${section.ref}`, chapterKey: chapter.key, ref: section.ref });
      }
      if (chapter.sections.length === 0 && !readOnly) {
        push({ kind: 'empty', key: `empty:${chapter.key}`, chapterKey: chapter.key });
      }
    }
    chapters.push({ key: chapter.key, first, last: rows.length - 1 });
  }

  return { rows, chapters, sectionIndex, rowIndex, rawIndex };
}

export interface RowSpan {
  start: number;
  end: number;
}

export function viewRefFromRows(model: DocumentRowModel, span: (index: number) => RowSpan | undefined, limit: number): string | null {
  for (const chapter of model.chapters) {
    const top = span(chapter.first);
    const bottom = span(chapter.last);
    if (!top || !bottom) continue;
    if (bottom.end < limit) continue;
    if (top.start > limit) return null;
    let current: string | null = null;
    for (let index = chapter.first; index <= chapter.last; index++) {
      const row = model.rows[index];
      if (row.kind !== 'section') continue;
      const sectionSpan = span(index);
      if (!sectionSpan || sectionSpan.start > limit) break;
      current = row.ref;
    }
    return current;
  }
  return null;
}
