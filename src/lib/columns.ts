import { Section, SpecWorkspace, getAncestors, getDescendants, getSection, getSiblings } from '../core';

export interface ColumnGroup {
  key: string;
  chapterKey: string;
  parentRef: string | null;
  label: string | null;
  preamble: string | null;
  sections: Section[];
}

export interface Column {
  depth: number;
  groups: ColumnGroup[];
}

export function buildColumns(spec: SpecWorkspace): Column[] {
  const columns: Column[] = [];
  const columnAt = (depth: number): Column => {
    while (columns.length <= depth) columns.push({ depth: columns.length, groups: [] });
    return columns[depth];
  };
  for (const chapter of spec.chapters) {
    columnAt(0).groups.push({
      key: `${chapter.key}#`,
      chapterKey: chapter.key,
      parentRef: null,
      label: chapter.path,
      preamble: chapter.preamble || null,
      sections: [],
    });
    for (const section of chapter.sections) {
      const column = columnAt(section.depth);
      const key = `${chapter.key}#${section.parentId ?? ''}`;
      const last = column.groups[column.groups.length - 1];
      if (last && last.key === key) {
        last.sections.push(section);
        continue;
      }
      column.groups.push({
        key,
        chapterKey: chapter.key,
        parentRef: `${chapter.key}#${section.parentId}`,
        label: null,
        preamble: null,
        sections: [section],
      });
    }
  }
  return columns;
}

export function columnNeighbor(spec: SpecWorkspace, ref: string | null, direction: 'up' | 'down'): string | null {
  const current = getSection(spec, ref);
  if (!current) return spec.sections[0]?.ref ?? null;
  const column = spec.sections.filter((s) => s.depth === current.depth);
  const next = column[column.indexOf(current) + (direction === 'up' ? -1 : 1)];
  return next ? next.ref : null;
}

export type CardLight = 'selected' | 'within' | 'lineage' | 'near' | 'far';

export function cardLights(spec: SpecWorkspace, selectedRef: string | null): Map<string, CardLight> {
  const lights = new Map<string, CardLight>();
  const selected = getSection(spec, selectedRef);
  if (!selected) return lights;
  for (const sibling of getSiblings(spec, selected)) lights.set(sibling.ref, 'near');
  for (const ancestor of getAncestors(spec, selected)) lights.set(ancestor.ref, 'lineage');
  for (const below of getDescendants(spec, selected)) lights.set(below.ref, 'within');
  lights.set(selected.ref, 'selected');
  return lights;
}

export function alignmentTargets(spec: SpecWorkspace, selectedRef: string | null): Map<number, string[]> {
  const targets = new Map<number, string[]>();
  const selected = getSection(spec, selectedRef);
  if (!selected) return targets;
  for (const ancestor of getAncestors(spec, selected)) targets.set(ancestor.depth, [ancestor.ref]);
  targets.set(selected.depth, [selected.ref]);
  for (const below of getDescendants(spec, selected)) {
    targets.set(below.depth, [...(targets.get(below.depth) ?? []), below.ref]);
  }
  return targets;
}
