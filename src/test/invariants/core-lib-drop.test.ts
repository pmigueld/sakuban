import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { REFUSAL_TEXT, buildWorkspace, relocationPlan } from '../../core';
import { Box, placementAt, previewDrop } from '../../lib/drop';
import { specFromPlans, specPlansArbitrary } from './coreArbitraries';

const DROP_RUNS = 150;
const GONE = 'That section is no longer in the specification.';
const OTHER_CHAPTER = 'Sections move within their own chapter.';


const TIMEOUT = 30_000;

describe('drop invariants', () => {
  it('the placement zone is the right-hand strip, capped at 72 pixels or 28% of the card, and the rest of the card is before or after', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        fc.record({ left: fc.integer({ min: -50, max: 50 }), top: fc.integer({ min: -50, max: 50 }), width: fc.integer({ min: 0, max: 600 }), height: fc.integer({ min: 0, max: 400 }) }),
        fc.integer({ min: -100, max: 700 }),
        fc.integer({ min: -100, max: 500 }),
        (box: Box, x, y) => {
          const placement = placementAt(box, x, y);
          expect(['before', 'after', 'child']).toContain(placement);
          const zone = Math.min(72, box.width * 0.28);
          if (x >= box.left + box.width - zone) expect(placement).toBe('child');
          else if (y < box.top + box.height / 2) expect(placement).toBe('before');
          else expect(placement).toBe('after');
        }
      ),
      { numRuns: DROP_RUNS }
    );
    const wide: Box = { left: 100, top: 50, width: 400, height: 100 };
    expect(placementAt(wide, 100 + 400 - 72, 60)).toBe('child');
    expect(placementAt(wide, 100 + 400 - 73, 60)).toBe('before');
    const narrow: Box = { left: 0, top: 0, width: 200, height: 100 };
    expect(placementAt(narrow, 200 - 56, 10)).toBe('child');
    expect(placementAt(narrow, 200 - 57, 10)).toBe('before');
  });

  it('a drop preview says what the core would do, or gives the core’s refusal sentence', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), fc.nat({ max: 1000003 }), fc.constantFrom('before', 'after', 'child'), (plans, fromSeed, toSeed, placement) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const section = workspace.sections[fromSeed % workspace.sections.length];
        const target = workspace.sections[toSeed % workspace.sections.length];
        const preview = previewDrop(workspace, section.ref, target.ref, placement);
        if (section.chapterKey !== target.chapterKey) {
          expect(preview).toEqual({ ok: false, text: OTHER_CHAPTER });
          return;
        }
        const chapter = workspace.chapterByKey.get(section.chapterKey)!;
        const plan = relocationPlan(chapter, section, target, placement);
        if ('refused' in plan) {
          expect(preview).toEqual({ ok: false, text: REFUSAL_TEXT[plan.refused] });
          return;
        }
        expect(preview).toEqual({
          ok: true,
          fromLevel: section.level,
          level: plan.level,
          parentRef: plan.parentId === null ? null : `${section.chapterKey}#${plan.parentId}`,
          text: placement === 'child' ? `Into “${target.title}”` : placement === 'before' ? `In front of “${target.title}”` : `After “${target.title}”`,
        });
        if (preview.ok) {
          expect(preview.level).toBeGreaterThanOrEqual(1);
          expect(preview.level).toBeLessThanOrEqual(6);
          if (preview.parentRef !== null) expect(workspace.sectionByRef.has(preview.parentRef)).toBe(true);
        }
      }),
      { numRuns: DROP_RUNS }
    );
  });

  it('a drop preview of a missing section or target says it is gone, and never crosses chapters', { timeout: TIMEOUT }, () => {
    const workspace = buildWorkspace(
      specFromPlans([
        { titled: false, pinned: false, parentSeed: null, sections: [{ level: 1, pinned: false, links: [] }, { level: 2, pinned: false, links: [] }] },
        { titled: false, pinned: false, parentSeed: null, sections: [{ level: 1, pinned: false, links: [] }] },
      ])
    );
    const [first, , other] = workspace.sections;
    expect(previewDrop(workspace, 'gone#gone', first.ref, 'after')).toEqual({ ok: false, text: GONE });
    expect(previewDrop(workspace, first.ref, 'gone#gone', 'after')).toEqual({ ok: false, text: GONE });
    expect(previewDrop(workspace, first.ref, other.ref, 'child')).toEqual({ ok: false, text: OTHER_CHAPTER });
  });
});
