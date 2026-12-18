import type { RunBadgeData } from '../../lib/runSelectors';
import type { Chapter, Section, SpecWorkspace } from '../../core';
import { getLineage, getSection } from '../../core';

export interface ContentsRowCommon {
  key: string;
  value: string;
  label: string;
  level: number;
  posinset: number;
  setsize: number;
  itemId: string;
  labelId: string;
}

export interface ContentsChapterRow extends ContentsRowCommon {
  kind: 'chapter';
  chapter: Chapter;
  title: Section | null;
  open: boolean;
  branch: boolean;
  here: boolean;
  inside: boolean;
  runs: RunBadgeData | undefined;
  selected: boolean;
}

export interface ContentsSectionRow extends ContentsRowCommon {
  kind: 'section';
  section: Section;
  branch: boolean;
  lineage: boolean;
  here: boolean;
  runs: RunBadgeData | undefined;
  selected: boolean;
}

export type ContentsRow = ContentsChapterRow | ContentsSectionRow;

export interface ContentsRowModel {
  rows: ContentsRow[];
  indexOfValue: Map<string, number>;
  rowIndex: Map<string, number>;
  chapterIndexOfKey: Map<string, number>;
  parentIndex: Map<string, number>;
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, '-');
}

function itemId(index: number, value: string): string {
  return `contents-item-${index}-${slug(value)}`;
}

function labelId(index: number, value: string): string {
  return `contents-label-${index}-${slug(value)}`;
}

export function buildContentsRows(
  spec: SpecWorkspace,
  selectedRef: string | null,
  viewRef: string | null,
  closed: Record<string, boolean>,
  runs: ReadonlyMap<string, RunBadgeData>
): ContentsRowModel {
  const rows: ContentsRow[] = [];
  const indexOfValue = new Map<string, number>();
  const rowIndex = new Map<string, number>();
  const chapterIndexOfKey = new Map<string, number>();
  const parentIndex = new Map<string, number>();
  const push = (row: ContentsRow): void => {
    rowIndex.set(row.key, rows.length);
    rows.push(row);
  };
  const selected = getSection(spec, selectedRef);
  const lineage = new Set<string>();
  if (selected) {
    for (const step of getLineage(spec, selected)) {
      if (step.kind === 'section') lineage.add(step.section.ref);
    }
  }
  const hereChapter = viewRef ? viewRef.slice(0, viewRef.indexOf('#')) : null;

  spec.chapters.forEach((chapter, chapterAt) => {
    const first = chapter.sections[0];
    const title = first && first.level === 1 && first.title === chapter.title ? first : null;
    const open = !closed[chapter.key];
    const value = title?.ref ?? `chapter:${chapter.key}`;
    const chapterIndex = rows.length;
    const titleSelected = title !== null && selectedRef === title.ref;
    push({
      kind: 'chapter',
      key: `chapter:${chapter.key}`,
      value,
      label: chapter.title,
      level: 1,
      posinset: chapterAt + 1,
      setsize: spec.chapters.length,
      itemId: itemId(chapterIndex, value),
      labelId: labelId(chapterIndex, value),
      chapter,
      title,
      open,
      branch: chapter.sections.some((section) => section !== title),
      here: !titleSelected && ((title !== null && viewRef === title.ref) || (!open && hereChapter === chapter.key)),
      inside: selected?.chapterKey === chapter.key && !titleSelected,
      runs: title ? runs.get(title.ref) : undefined,
      selected: selectedRef === value,
    });
    indexOfValue.set(value, chapterIndex);
    chapterIndexOfKey.set(chapter.key, chapterIndex);
    if (!open) return;

    const nodes = new Map<string, { section: Section; children: Section[] }>();
    for (const section of chapter.sections) {
      if (section !== title) nodes.set(section.id, { section, children: [] });
    }
    const roots: Section[] = [];
    for (const node of nodes.values()) {
      const parent = node.section.parentId ? nodes.get(node.section.parentId) : undefined;
      if (parent) parent.children.push(node.section);
      else roots.push(node.section);
    }

    const walk = (siblings: Section[], level: number, parentAt: number) => {
      siblings.forEach((section, at) => {
        const index = rows.length;
        const branch = (nodes.get(section.id)?.children.length ?? 0) > 0;
        push({
          kind: 'section',
          key: `section:${section.ref}`,
          value: section.ref,
          label: section.title,
          level,
          posinset: at + 1,
          setsize: siblings.length,
          itemId: itemId(index, section.ref),
          labelId: labelId(index, section.ref),
          section,
          branch,
          lineage: lineage.has(section.ref),
          here: viewRef === section.ref && selectedRef !== section.ref,
          runs: runs.get(section.ref),
          selected: selectedRef === section.ref,
        });
        indexOfValue.set(section.ref, index);
        parentIndex.set(section.ref, parentAt);
        if (branch) walk(nodes.get(section.id)!.children, level + 1, index);
      });
    };
    walk(roots, 2, chapterIndex);
  });

  return { rows, indexOfValue, rowIndex, chapterIndexOfKey, parentIndex };
}
