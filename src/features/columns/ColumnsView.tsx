import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { compileContext, getAncestors, getSection } from '../../core';
import { select } from '../../store/actions';
import { useApp } from '../../store/store';
import { SpecProvider } from '../../store/specContext';
import { alignmentTargets, buildColumns, cardLights, withChildSlot } from '../../lib/columns';
import { groupRunsByRef } from '../../lib/runs';
import { IncomingNewChapters } from '../incoming/Incoming';
import { Column, type ColumnHandle } from './Column';
import { DragGhost } from './DragGhost';
import { useCanvasGestures } from './useCanvasGestures';

export function ColumnsView({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const editingRef = useApp((s) => s.editingRef);
  const editSession = useApp((s) => s.editSession);
  const runs = useApp((s) => s.runs);
  const contextHighlight = useApp((s) => s.contextHighlight);
  const scope = useApp((s) => s.scope);
  const scrollNonce = useApp((s) => s.scrollNonce);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);
  const canvas = useRef<HTMLDivElement>(null);
  const gestures = useCanvasGestures({ canvas, readOnly });
  const handles = useRef<Array<ColumnHandle | null>>([]);
  const settled = useRef(false);
  const [resized, setResized] = useState(0);
  const [ready, setReady] = useState(0);
  const onReady = useCallback(() => setReady((count) => count + 1), []);

  const tree = useMemo(() => buildColumns(spec), [spec]);
  const columns = useMemo(() => (readOnly || editingRef ? tree : withChildSlot(tree, spec, selectedRef)), [tree, spec, selectedRef, editingRef, readOnly]);
  const lights = useMemo(() => cardLights(spec, selectedRef), [spec, selectedRef]);
  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);
  const selected = getSection(spec, selectedRef);
  const trail = useMemo(() => (selected ? [...getAncestors(spec, selected), selected] : []), [spec, selected]);
  const dragged = gestures.dragRef ? getSection(spec, gestures.dragRef) : undefined;

  const sent = useMemo(() => {
    if (!contextHighlight || !selected) return null;
    const context = compileContext(spec, selected.ref, scope);
    if (!context) return null;
    return new Set([...context.includedRefs, ...context.parts.filter((part) => part.role === 'preamble').map((part) => part.ref)]);
  }, [contextHighlight, spec, selected, scope]);

  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root) return;
    if (ready < columns.length) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = settled.current && !reduce ? 'smooth' : 'auto';
    settled.current = true;
    const targets = alignmentTargets(spec, selectedRef);

    for (const column of columns) {
      handles.current[column.depth]?.align(targets.get(column.depth) ?? null, !selectedRef, behavior);
    }

    const own = selected ? handles.current[selected.depth]?.element : null;
    if (own) root.scrollTo({ left: Math.max(0, own.offsetLeft - (root.clientWidth - own.offsetWidth) / 2), behavior });
  }, [spec, selectedRef, selected, editingRef, scrollNonce, contentsOpen, marginOpen, resized, columns.length, ready]);

  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setResized((n) => n + 1));
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <SpecProvider spec={spec}>
      <div className="gcanvas-frame">
        <div className="gtrail-strip">
          {trail.length > 0 && (
            <nav className="gtrail on-page" aria-label="Path to the selected section">
              {trail.map((section, index) => (
                <span key={section.ref} className="inline-flex min-w-0 items-center">
                  {index > 0 && <ChevronRight size={11} className="shrink-0 text-ink-3" />}
                  <button type="button" className="gtrail-item" aria-current={index === trail.length - 1 ? 'true' : undefined} onClick={() => select(section.ref)}>
                    {section.title}
                  </button>
                </span>
              ))}
            </nav>
          )}
        </div>
        <div ref={canvas} className="gcanvas" tabIndex={-1}>
          {columns.map((column) => (
            <Column
              key={column.depth}
              ref={(handle) => {
                handles.current[column.depth] = handle;
              }}
              column={column}
              spec={spec}
              readOnly={readOnly}
              selected={selected}
              selectedRef={selectedRef}
              sent={sent}
              lights={lights}
              runsByRef={runsByRef}
              editingRef={editingRef}
              editor={!readOnly && editSession ? editSession.actor : null}
              gestures={gestures}
              resized={resized}
              onReady={onReady}
            />
          ))}
        </div>
        <IncomingNewChapters readOnly={readOnly} place="card" />
        {dragged && gestures.aimState && (
          <DragGhost
            ref={gestures.ghostRef}
            title={dragged.title}
            fromLevel={dragged.level}
            aim={gestures.aimState}
            level={gestures.ghostLevel}
            text={gestures.ghostText}
          />
        )}
      </div>
    </SpecProvider>
  );
}
