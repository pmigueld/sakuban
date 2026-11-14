/**
 * The specification laid out the way Gingko lays out a tree: one column per depth, each column
 * holding every section at that depth in reading order, grouped by the section they sit under.
 */
import { Section, SpecWorkspace, getAncestors, getDescendants, getSection, getSiblings } from '../core';

export interface ColumnGroup {
  key: string;
  chapterKey: string;
  /** Ref of the section these are subsections of; null for the top sections of a chapter. */
  parentRef: string | null;
  /** The chapter's file path, shown above its top sections so the reader knows which file they are in. */
  label: string | null;
  /** What the chapter says before its first heading; only on the group of its top sections. */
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
    // Every chapter has a place in the first column, even one that has no sections yet.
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

/** The section above or below in the same column, across groups and chapters. null at either end. */
export function columnNeighbor(spec: SpecWorkspace, ref: string | null, direction: 'up' | 'down'): string | null {
  const current = getSection(spec, ref);
  if (!current) return spec.sections[0]?.ref ?? null;
  const column = spec.sections.filter((s) => s.depth === current.depth);
  const next = column[column.indexOf(current) + (direction === 'up' ? -1 : 1)];
  return next ? next.ref : null;
}

/** How brightly a card is drawn, from the selection outward. */
export type CardLight = 'selected' | 'within' | 'lineage' | 'near' | 'far';

/**
 * Lights the tree around the selection: the selected card, everything beneath it, its ancestors,
 * and its siblings. Everything else recedes. With nothing selected every card is lit evenly.
 */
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

/**
 * For each column, the refs that should be brought to the middle of it: the ancestor in the
 * columns to the left, the selection in its own, and its descendants in the columns to the right.
 * A column with nothing related to the selection is left where it is.
 */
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
