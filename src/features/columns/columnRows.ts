import { Section } from '../../core';

export interface ColumnRowGroup {
  key: string;
  chapterKey: string;
  parentRef: string | null;
  label: string | null;
  preamble: string | null;
  sections: ReadonlyArray<Section>;
  slot?: string;
}

export interface ColumnRowsInput {
  depth: number;
  groups: ReadonlyArray<ColumnRowGroup>;
}

export type ColumnRow =
  | { kind: 'label'; key: string; label: string; gap: number }
  | { kind: 'preamble'; key: string; chapterKey: string; text: string; gap: number; first: boolean; last: boolean }
  | { kind: 'add-first'; key: string; chapterKey: string; gap: number }
  | { kind: 'card'; key: string; ref: string; section: Section; chapterKey: string; gap: number; first: boolean; last: boolean }
  | { kind: 'slot'; key: string; parentRef: string; gap: number };

const GROUP_GAP = 8;
const CARD_GAP = 1;
const SLOT_GAP = 6;
const ADD_FIRST_GAP = 2;

export function cardRowKey(ref: string): string {
  return `card:${ref}`;
}

export function columnRows(column: ColumnRowsInput, readOnly: boolean): ColumnRow[] {
  const rows: ColumnRow[] = [];
  column.groups.forEach((group, groupIndex) => {
    let firstOfGroup = true;
    const gapFor = (base: number): number => {
      const gap = firstOfGroup && groupIndex > 0 ? GROUP_GAP : firstOfGroup ? 0 : base;
      firstOfGroup = false;
      return gap;
    };
    if (group.label !== null) rows.push({ kind: 'label', key: `${group.key}/label`, label: group.label, gap: gapFor(0) });
    const cards = group.sections.length + (group.preamble === null ? 0 : 1);
    if (group.preamble !== null) {
      rows.push({ kind: 'preamble', key: `${group.key}/preamble`, chapterKey: group.chapterKey, text: group.preamble, gap: gapFor(0), first: true, last: cards === 1 });
    }
    if (group.parentRef === null && group.sections.length === 0 && !readOnly) {
      rows.push({ kind: 'add-first', key: `${group.key}/first`, chapterKey: group.chapterKey, gap: gapFor(ADD_FIRST_GAP) });
    }
    group.sections.forEach((section, index) => {
      rows.push({
        kind: 'card',
        key: cardRowKey(section.ref),
        ref: section.ref,
        section,
        chapterKey: section.chapterKey,
        gap: gapFor(index === 0 && group.preamble === null ? 0 : CARD_GAP),
        first: index === 0 && group.preamble === null,
        last: index === group.sections.length - 1,
      });
    });
    if (group.slot !== undefined) {
      const afterCard = group.sections.length > 0 || group.preamble !== null;
      rows.push({ kind: 'slot', key: `${group.key}/slot`, parentRef: group.slot, gap: gapFor(afterCard ? SLOT_GAP : 0) });
    }
  });
  return rows;
}

export function rowEstimate(row: ColumnRow): number {
  switch (row.kind) {
    case 'label':
      return row.gap + 20;
    case 'preamble':
      return row.gap + textEstimate(row.text);
    case 'add-first':
      return row.gap + 22;
    case 'card':
      return row.gap + textEstimate(row.section.body);
    case 'slot':
      return row.gap + 44;
  }
}

function textEstimate(text: string): number {
  let lines = 0;
  for (const line of text.split('\n')) lines += line.length === 0 ? 0.55 : Math.max(1, Math.ceil(line.length / 56));
  return Math.round(34 + lines * 17);
}
