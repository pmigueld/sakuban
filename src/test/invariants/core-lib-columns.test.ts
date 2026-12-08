import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { buildWorkspace, getAncestors, getDescendants, getSection, getSiblings } from '../../core';
import { alignmentTargets, buildColumns, cardLights, columnNeighbor, withChildSlot } from '../../lib/columns';
import { specFromPlans, specPlansArbitrary } from './coreArbitraries';

const COLUMN_RUNS = 120;


const TIMEOUT = 30_000;

describe('column invariants', () => {
  it('every section appears in exactly one group, at the column of its depth, grouped by its parent', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const columns = buildColumns(workspace);
        const grouped = columns.flatMap((column) => column.groups.flatMap((group) => group.sections.map((section) => section.ref)));
        expect(grouped.length).toBe(workspace.sections.length);
        expect(new Set(grouped).size).toBe(grouped.length);
        for (const chapter of workspace.chapters) {
          const groups = columns[0].groups.filter((group) => group.chapterKey === chapter.key);
          expect(groups.length).toBe(1);
          expect(groups[0].key).toBe(`${chapter.key}#`);
          expect(groups[0].parentRef).toBeNull();
          expect(groups[0].sections.map((section) => section.id)).toEqual(chapter.sections.filter((section) => section.parentId === null).map((section) => section.id));
        }
        for (const column of columns) {
          const keys = column.groups.map((group) => group.key);
          expect(new Set(keys).size).toBe(keys.length);
          for (const group of column.groups) {
            for (const section of group.sections) {
              expect(section.depth).toBe(column.depth);
              if (column.depth > 0) {
                expect(group.key).toBe(`${section.chapterKey}#${section.parentId}`);
                expect(group.parentRef).toBe(group.key);
                expect(getSection(workspace, group.parentRef)).not.toBeNull();
              } else {
                expect(section.parentId).toBeNull();
              }
            }
          }
        }
      }),
      { numRuns: COLUMN_RUNS }
    );
  });

  it('groups keep document order, and sections inside a group keep their document order', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, (plans) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const order = new Map(workspace.sections.map((section, index) => [section.ref, index]));
        for (const column of buildColumns(workspace)) {
          column.groups.forEach((group, index) => {
            group.sections.forEach((section, position) => {
              if (position > 0) expect(order.get(section.ref)!).toBeGreaterThan(order.get(group.sections[position - 1].ref)!);
            });
            if (index > 0) {
              const previous = column.groups[index - 1];
              if (previous.sections.length > 0 && group.sections.length > 0) {
                expect(order.get(group.sections[0].ref)!).toBeGreaterThan(order.get(previous.sections[0].ref)!);
              }
            }
          });
        }
      }),
      { numRuns: COLUMN_RUNS }
    );
  });

  it('a child slot is added once, at the parent’s next column, without disturbing the groups already there', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const columns = buildColumns(workspace);
        const section = workspace.sections[seed % workspace.sections.length];
        const before = JSON.parse(JSON.stringify(columns));
        const result = withChildSlot(columns, workspace, section.ref);
        expect(JSON.parse(JSON.stringify(columns))).toEqual(before);
        if (section.level >= 6) {
          expect(result).toBe(columns);
          return;
        }
        const slots = result.flatMap((column) => column.groups.filter((group) => group.slot === section.ref));
        expect(slots.length).toBe(1);
        const slotColumn = result.find((column) => column.groups.some((group) => group.slot === section.ref))!;
        expect(slotColumn.depth).toBe(section.depth + 1);
        expect(slots[0].parentRef).toBe(section.ref);
        if (slots[0].sections.length === 0) {
          expect(slots[0].key).toBe(`${section.ref}/slot`);
        } else {
          expect(slots[0].key).toBe(`${section.chapterKey}#${section.id}`);
          expect(slots[0].sections.map((other) => other.id)).toEqual(section.childIds);
        }
        const withoutSlot = result
          .map((column) => ({
            depth: column.depth,
            groups: column.groups
              .filter((group) => group.slot !== section.ref || group.sections.length > 0)
              .map(({ slot: _slot, ...group }) => group),
          }))
          .filter((column) => column.groups.length > 0);
        expect(withoutSlot).toEqual(columns);
        expect(withChildSlot(result, workspace, section.ref)).toEqual(result);
        const target = result.find((column) => column.groups.some((group) => group.slot === section.ref))!;
        const slotIndex = target.groups.findIndex((group) => group.slot === section.ref);
        const place = workspace.sections.findIndex((other) => other.ref === section.ref);
        const order = new Map(workspace.sections.map((other, index) => [other.ref, index]));
        target.groups.forEach((group, index) => {
          if (index === slotIndex || group.sections.length === 0) return;
          if (index < slotIndex) expect(order.get(group.sections[0].ref)!).toBeLessThan(place);
          else expect(order.get(group.sections[0].ref)!).toBeGreaterThan(place);
        });
      }),
      { numRuns: COLUMN_RUNS }
    );
  });

  it('a child slot is left alone for an unknown section', { timeout: TIMEOUT }, () => {
    const workspace = buildWorkspace(specFromPlans([{ titled: false, pinned: false, parentSeed: null, sections: [{ level: 1, pinned: false, links: [] }] }]));
    const columns = buildColumns(workspace);
    expect(withChildSlot(columns, workspace, null)).toBe(columns);
    expect(withChildSlot(columns, workspace, 'gone#gone')).toBe(columns);
  });

  it('card lights mark exactly the selected, its siblings, its ancestors and its descendants, each with its own light', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const section = workspace.sections[seed % workspace.sections.length];
        const lights = cardLights(workspace, section.ref);
        const related = new Set([section.ref, ...getSiblings(workspace, section).map((other) => other.ref), ...getAncestors(workspace, section).map((other) => other.ref), ...getDescendants(workspace, section).map((other) => other.ref)]);
        expect(lights.size).toBe(related.size);
        expect(lights.get(section.ref)).toBe('selected');
        for (const sibling of getSiblings(workspace, section)) if (sibling.ref !== section.ref) expect(lights.get(sibling.ref)).toBe('near');
        for (const ancestor of getAncestors(workspace, section)) expect(lights.get(ancestor.ref)).toBe('lineage');
        for (const below of getDescendants(workspace, section)) expect(lights.get(below.ref)).toBe('within');
        expect(cardLights(workspace, 'gone#gone').size).toBe(0);
      }),
      { numRuns: COLUMN_RUNS }
    );
  });

  it('alignment targets hold the selected, its ancestors and its descendants once each, under their own depths', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const section = workspace.sections[seed % workspace.sections.length];
        const targets = alignmentTargets(workspace, section.ref);
        const related = [section, ...getAncestors(workspace, section), ...getDescendants(workspace, section)];
        const refs = [...targets.values()].flat();
        expect(new Set(refs).size).toBe(related.length);
        expect(refs.length).toBe(related.length);
        for (const [depth, list] of targets) {
          for (const ref of list) expect(workspace.sectionByRef.get(ref)!.depth).toBe(depth);
        }
        expect(targets.get(section.depth)).toContain(section.ref);
        expect([...targets.keys()].sort((a, b) => a - b)).toEqual([...new Set(related.map((other) => other.depth))].sort((a, b) => a - b));
        expect(alignmentTargets(workspace, 'gone#gone').size).toBe(0);
      }),
      { numRuns: COLUMN_RUNS }
    );
  });

  it('the column neighbour is the next or previous section at the same depth in reading order', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const section = workspace.sections[seed % workspace.sections.length];
        const sameDepth = workspace.sections.filter((other) => other.depth === section.depth);
        const position = sameDepth.indexOf(section);
        expect(columnNeighbor(workspace, section.ref, 'up')).toBe(position > 0 ? sameDepth[position - 1].ref : null);
        expect(columnNeighbor(workspace, section.ref, 'down')).toBe(position + 1 < sameDepth.length ? sameDepth[position + 1].ref : null);
        expect(columnNeighbor(workspace, null, 'down')).toBe(workspace.sections[0].ref);
        expect(columnNeighbor(workspace, null, 'up')).toBe(workspace.sections[0].ref);
      }),
      { numRuns: COLUMN_RUNS }
    );
  });
});
