/**
 * What a card drag shows before the card is let go: where a pointer means the section will land,
 * and the hierarchy it will have there. Nothing here changes the specification.
 */
import { Placement, REFUSAL_TEXT, SpecWorkspace, getSection, relocationPlan } from '../core';

/** The part of a rectangle the placement needs. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The right-hand strip of a card that means "as a subsection": a third of a card, at most 72px. */
const CHILD_ZONE_MAX = 72;
const CHILD_ZONE_SHARE = 0.28;

/** Where a pointer over a card means the dragged section goes: a subsection, or in front of or after it. */
export function placementAt(box: Box, x: number, y: number): Placement {
  const zone = Math.min(CHILD_ZONE_MAX, box.width * CHILD_ZONE_SHARE);
  if (x >= box.left + box.width - zone) return 'child';
  return y < box.top + box.height / 2 ? 'before' : 'after';
}

export type DropPreview =
  | {
      ok: true;
      /** The heading level the section has now. */
      fromLevel: number;
      /** The heading level it takes there. */
      level: number;
      /** Ref of the section it ends up beneath; null at the top of its chapter. */
      parentRef: string | null;
      /** One line for the reader, e.g. `Into “Principles”`. */
      text: string;
    }
  | {
      ok: false;
      /** One sentence for the reader, why the section cannot go there. */
      text: string;
    };

const OTHER_CHAPTER = 'Sections move within their own chapter.';
const GONE = 'That section is no longer in the specification.';

/** What dropping `ref` on `targetRef` at `placement` would do, or why it would be refused. */
export function previewDrop(spec: SpecWorkspace, ref: string, targetRef: string, placement: Placement): DropPreview {
  const section = getSection(spec, ref);
  const target = getSection(spec, targetRef);
  if (!section || !target) return { ok: false, text: GONE };
  if (section.chapterKey !== target.chapterKey) return { ok: false, text: OTHER_CHAPTER };

  const chapter = spec.chapterByKey.get(section.chapterKey);
  if (!chapter) return { ok: false, text: GONE };

  const plan = relocationPlan(chapter, section, target, placement);
  if ('refused' in plan) return { ok: false, text: REFUSAL_TEXT[plan.refused] };

  const title = target.title;
  const text = placement === 'child' ? `Into “${title}”` : placement === 'before' ? `In front of “${title}”` : `After “${title}”`;
  return {
    ok: true,
    fromLevel: section.level,
    level: plan.level,
    parentRef: plan.parentId === null ? null : `${section.chapterKey}#${plan.parentId}`,
    text,
  };
}
