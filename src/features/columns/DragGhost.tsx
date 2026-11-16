import type { Ref } from 'react';
import type { DropPreview } from '../../lib/drop';

/** `## → ###`, or one value when the heading keeps its level. */
function levelBadge(from: number, to: number): string {
  return from === to ? '#'.repeat(to) : `${'#'.repeat(from)} → ${'#'.repeat(to)}`;
}

/**
 * The card being dragged, following the pointer: its title, the heading level it will have, and
 * where it goes. Its position is written by the drag through `ref`, not by React.
 */
export function DragGhost({ ref, title, fromLevel, preview }: { ref: Ref<HTMLDivElement>; title: string; fromLevel: number; preview: DropPreview | null }) {
  const refused = preview !== null && !preview.ok;
  return (
    <div ref={ref} className="gdrag-ghost" data-state={refused ? 'refused' : preview ? 'ok' : 'idle'} aria-hidden="true">
      <span className="gdrag-title">{title}</span>
      {preview?.ok && <span className="gdrag-level">{levelBadge(fromLevel, preview.level)}</span>}
      <span className="gdrag-where">{preview ? preview.text : 'Move over a card to choose where it goes'}</span>
    </div>
  );
}
