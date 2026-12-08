import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { Chapter, Placement, Refusal, RelocationPlan, Section, parseChapter, relocateSection, relocationPlan } from '../../core';
import { EDIT_LINES, chapterContents, parseContent, specFromPlans, specPlansArbitrary } from './coreArbitraries';

const CONTENTS = chapterContents(EDIT_LINES, 4);
const DOCS = CONTENTS.map((content) => parseContent(content));
const RELOCATE_RUNS = 150;

function subtreeOf(chapter: Chapter, section: Section): Section[] {
  return chapter.sections.filter((other) => other.headingLine >= section.headingLine && other.headingLine < section.subtreeEndLine);
}

function expectedPlan(chapter: Chapter, section: Section, target: Section, placement: Placement): RelocationPlan | Refusal {
  const inside = target.headingLine >= section.headingLine && target.headingLine < section.subtreeEndLine;
  if (inside) return target === section && placement !== 'child' ? 'same-place' : 'into-itself';
  const level = placement === 'child' ? target.level + 1 : target.level;
  const delta = level - section.level;
  if (subtreeOf(chapter, section).some((other) => other.level + delta > 6 || other.level + delta < 1)) return 'too-deep';
  const line = placement === 'before' ? target.headingLine : target.subtreeEndLine;
  const lands = line >= section.subtreeEndLine ? line - (section.subtreeEndLine - section.headingLine) : line;
  if (lands === section.headingLine && delta === 0) return 'same-place';
  return { level, delta, parentId: placement === 'child' ? target.id : target.parentId };
}

function parentTitle(chapter: Chapter, id: string | null): string | null | undefined {
  if (id === null) return null;
  return chapter.sections.find((section) => section.id === id)?.title;
}

function shape(chapter: Chapter, sections: readonly Section[]): string[] {
  return sections.map((section) => `${section.title}\u0000${parentTitle(chapter, section.parentId)}\u0000${section.level}`).sort();
}


const TIMEOUT = 30_000;

describe('relocation invariants', () => {
  it('a plan refuses for exactly the stated reason, or states the level and parent the move would give', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    let checked = 0;
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        for (const target of chapter.sections) {
          for (const placement of ['before', 'after', 'child'] as const) {
            checked += 1;
            const plan = relocationPlan(chapter, section, target, placement);
            const expected = expectedPlan(chapter, section, target, placement);
            if (JSON.stringify(plan) !== JSON.stringify(typeof expected === 'string' ? { refused: expected } : expected)) {
              violations.push(`${chapter.content}\u0000${section.title}\u0000${target.title}\u0000${placement}`);
            }
          }
        }
      }
    }
    expect(checked).toBe(56328);
    expect(violations).toEqual([]);
  });

  it('a completed relocation moves exactly the planned subtree to exactly the planned place, and everything else keeps its parent and level', { timeout: TIMEOUT }, () => {
    const violations: string[] = [];
    for (const chapter of DOCS) {
      for (const section of chapter.sections) {
        for (const target of chapter.sections) {
          for (const placement of ['before', 'after', 'child'] as const) {
            const plan = expectedPlan(chapter, section, target, placement);
            const result = relocateSection(chapter, section, target, placement);
            const fail = (stage: string) => violations.push(`${stage} ${chapter.content}\u0000${section.title}\u0000${target.title}\u0000${placement}`);
            if (typeof plan === 'string') {
              if (JSON.stringify(result) !== JSON.stringify({ refused: plan })) fail('refusal');
              continue;
            }
            if ('refused' in result) {
              if (result.refused !== 'unsafe') fail('unsafe only');
              continue;
            }
            if (result.level !== plan.level || result.delta !== plan.delta || result.parentId !== plan.parentId) {
              fail('plan');
              continue;
            }
            const after = parseContent(result.content);
            const moved = after.sections.find((now) => now.headingLine === result.headingLine);
            if (after.sections.length !== chapter.sections.length || !moved) {
              fail('count');
              continue;
            }
            if (moved.title !== section.title || moved.level !== plan.level) fail('landing');
            if (parentTitle(after, moved.parentId) !== parentTitle(chapter, plan.parentId)) fail('parent');
            const wanted = subtreeOf(chapter, section);
            const carried = after.sections.filter((now) => now.headingLine >= moved.headingLine && now.headingLine < moved.subtreeEndLine);
            if (JSON.stringify(carried.map((now) => [now.title, now.level])) !== JSON.stringify(wanted.map((before) => [before.title, before.level + plan.delta]))) {
              fail('subtree');
            }
            if (JSON.stringify(carried.map((now) => now.body)) !== JSON.stringify(wanted.map((before) => before.body))) {
              fail('subtree bytes');
            }
            const outsideBefore = chapter.sections.filter((other) => !wanted.includes(other));
            const outsideAfter = after.sections.filter((now) => !carried.includes(now));
            if (JSON.stringify(shape(after, outsideAfter)) !== JSON.stringify(shape(chapter, outsideBefore))) {
              fail('outside');
            }
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('every relocation of any two sections in a generated chapter either states a refusal or moves exactly the planned subtree', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        specPlansArbitrary,
        fc.nat({ max: 1000 }),
        fc.nat({ max: 1000 }),
        fc.constantFrom('before', 'after', 'child'),
        (plans, firstSeed, secondSeed, placement) => {
          const chapter = parseChapter(specFromPlans(plans)[0]);
          if (chapter.sections.length === 0) return;
          const section = chapter.sections[firstSeed % chapter.sections.length];
          const target = chapter.sections[secondSeed % chapter.sections.length];
          const plan = expectedPlan(chapter, section, target, placement);
          const result = relocateSection(chapter, section, target, placement);
          if (typeof plan === 'string') {
            expect(result).toEqual({ refused: plan });
            return;
          }
          if ('refused' in result) {
            expect(result.refused).toBe('unsafe');
            return;
          }
          const after = parseChapter({ path: chapter.path, content: result.content });
          expect(after.sections.length).toBe(chapter.sections.length);
          const moved = after.sections.find((now) => now.headingLine === result.headingLine)!;
          expect(moved.title).toBe(section.title);
          expect(moved.level).toBe(plan.level);
          expect(after.sections.filter((now) => now.headingLine >= moved.headingLine && now.headingLine < moved.subtreeEndLine).map((now) => now.title)).toEqual(
            subtreeOf(chapter, section).map((before) => before.title)
          );
        }
      ),
      { numRuns: RELOCATE_RUNS }
    );
  });
});
