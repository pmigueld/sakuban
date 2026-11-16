import type { Ref } from 'react';
import type { AimState } from './useCanvasGestures';

/** `## → ###`, or one value when the heading keeps its level. */
function levelBadge(from: number, to: number): string {
  return from === to ? '#'.repeat(to) : `${'#'.repeat(from)} → ${'#'.repeat(to)}`;
}

/**
 * The card being dragged, following the pointer: its title, the heading level it will have, and
 * where it goes. Its position is written by the gesture through `ref`, not by React.
 */
export function DragGhost({
  ref,
  title,
  fromLevel,
  aim,
  level,
  text,
}: {
  ref: Ref<HTMLDivElement>;
  title: string;
  fromLevel: number;
  /** Where the pointer is aimed: nowhere, a valid place, or a refused one. */
  aim: AimState;
  /** The heading level the card takes at a valid place; null anywhere else. */
  level: number | null;
  /** One line for the reader about the place under the pointer; null when there is none. */
  text: string | null;
}) {
  const state = aim === 'refused' ? 'refused' : aim === 'aimed' ? 'ok' : 'idle';
  return (
    <div ref={ref} className="gdrag-ghost" data-state={state} aria-hidden="true">
      <span className="gdrag-title">{title}</span>
      {level !== null && <span className="gdrag-level">{levelBadge(fromLevel, level)}</span>}
      <span className="gdrag-where">{text ?? 'Move over a card to choose where it goes'}</span>
    </div>
  );
}
