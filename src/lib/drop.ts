import { Placement, REFUSAL_TEXT, SpecWorkspace, getSection, relocationPlan } from '../core';

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CHILD_ZONE_MAX = 72;
const CHILD_ZONE_SHARE = 0.28;

export function placementAt(box: Box, x: number, y: number): Placement {
  const zone = Math.min(CHILD_ZONE_MAX, box.width * CHILD_ZONE_SHARE);
  if (x >= box.left + box.width - zone) return 'child';
  return y < box.top + box.height / 2 ? 'before' : 'after';
}

export type DropPreview =
  | {
      ok: true;
      fromLevel: number;
      level: number;
      parentRef: string | null;
      text: string;
    }
  | {
      ok: false;
      text: string;
    };

const OTHER_CHAPTER = 'Sections move within their own chapter.';
const GONE = 'That section is no longer in the specification.';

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
