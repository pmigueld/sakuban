import type { Ref } from 'react';
import type { AimState } from './useCanvasGestures';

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
  aim: AimState;
  level: number | null;
  text: string | null;
}) {
  const state = aim === 'refused' ? 'refused' : aim === 'aimed' ? 'ok' : 'idle';
  return (
    <div ref={ref} className="gdrag-ghost" data-state={state} aria-hidden="true">
      <span className="gdrag-title">{title}</span>
      {level !== null && <span className="gdrag-level">{fromLevel === level ? '#'.repeat(level) : `${'#'.repeat(fromLevel)} → ${'#'.repeat(level)}`}</span>}
      <span className="gdrag-where">{text ?? 'Move over a card to choose where it goes'}</span>
    </div>
  );
}
