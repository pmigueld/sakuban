import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronRight, GripVertical, MoreHorizontal, Pencil, Play, Plus } from 'lucide-react';
import { Chapter, Section, compileContext, getAncestors, getSection } from '../../core';
import { addFirstSection, addSection, addSectionAbove, openMargin, openRawChapter, select, startEditing } from '../../store/actions';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { useApp } from '../../store/store';
import { SpecProvider } from '../../store/specContext';
import { CardLight, alignmentTargets, buildColumns, cardLights, withChildSlot } from '../../lib/columns';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { Button, IconButton } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { Tooltip } from '../../ui/Tooltip';
import { InlineMarkdown, Markdown } from '../document/Markdown';
import { isInteractive, sectionMenu } from '../document/SectionBlock';
import { DraftEditor } from '../document/DraftEditor';
import { DragGhost } from './DragGhost';
import { type DropMark, useCanvasGestures } from './useCanvasGestures';

function cardDomId(ref: string): string {
  return `card:${ref}`;
}

interface CardProps {
  section: Section;
  chapter: Chapter;
  light: CardLight;
  editor: EditSessionActor | null;
  readOnly: boolean;
  runCount: number;
  runActive: boolean;
  dragging: boolean;
  drop: DropMark | null;
  dropParent: boolean;
  onHeadPointerDown: (ref: string, event: ReactPointerEvent<HTMLElement>) => void;
}

function sameCard(prev: CardProps, next: CardProps): boolean {
  const sameSection =
    prev.section === next.section ||
    (prev.section.ref === next.section.ref &&
      prev.section.title === next.section.title &&
      prev.section.body === next.section.body &&
      prev.section.level === next.section.level &&
      prev.section.status === next.section.status &&
      prev.section.childIds.length === next.section.childIds.length);
  return (
    prev.light === next.light &&
    sameSection &&
    prev.chapter.key === next.chapter.key &&
    prev.editor === next.editor &&
    prev.readOnly === next.readOnly &&
    prev.runCount === next.runCount &&
    prev.runActive === next.runActive &&
    prev.dragging === next.dragging &&
    prev.drop === next.drop &&
    prev.dropParent === next.dropParent &&
    prev.onHeadPointerDown === next.onHeadPointerDown
  );
}

const Card = memo(function Card({ section, chapter, light, editor, readOnly, runCount, runActive, dragging, drop, dropParent, onHeadPointerDown }: CardProps) {
  const selected = light === 'selected';
  const editing = editor !== null;
  return (
    <article
      id={cardDomId(section.ref)}
      data-ref={section.ref}
      data-light={light}
      data-editing={editing || undefined}
      data-dragging={dragging || undefined}
      data-drop={drop ?? undefined}
      data-drop-parent={dropParent || undefined}
      className="gcard"
      aria-current={selected ? 'true' : undefined}
      onClick={(event) => {
        if (isInteractive(event.target) || window.getSelection()?.toString()) return;
        if (!selected) select(section.ref);
      }}
      onDoubleClick={(event) => {
        if (readOnly || editing || isInteractive(event.target)) return;
        window.getSelection()?.removeAllRanges();
        startEditing(section.ref);
      }}
    >
      {editor ? (
        <DraftEditor actor={editor} place="card" level={section.level} chapterKey={chapter.key} />
      ) : (
        <>
          <header
            className="gcard-head"
            data-drag-handle={readOnly ? undefined : true}
            onPointerDown={readOnly ? undefined : (event) => onHeadPointerDown(section.ref, event)}
          >
            {!readOnly && <GripVertical size={13} className="gcard-grip" aria-hidden="true" />}
            <h3 className="gcard-title">
              <InlineMarkdown text={section.title} chapterKey={chapter.key} />
            </h3>
            <span className="gcard-meta">
              {section.status && <span className="ui-dot" data-status={section.status} title={`Status: ${section.status}`} />}
              {runCount > 0 && (
                <button
                  type="button"
                  className="gcard-runs"
                  title={`${runCount} run${runCount === 1 ? '' : 's'}. Show them`}
                  onClick={() => {
                    select(section.ref);
                    openMargin('runs');
                  }}
                >
                  {runActive && <span className="ui-dot" data-run="running" />}
                  {runCount}
                </button>
              )}
              {selected && !readOnly && (
                <span className="gcard-actions">
                  <IconButton size="sm" label="Run this section" tooltip="Run this section (R)" onClick={() => openMargin('runs')}>
                    <Play size={13} />
                  </IconButton>
                  <IconButton size="sm" label="Edit this section" tooltip="Edit (Enter)" onClick={() => startEditing(section.ref)}>
                    <Pencil size={13} />
                  </IconButton>
                  <Menu label="More actions" trigger={<MoreHorizontal size={14} />} items={sectionMenu(section)} />
                </span>
              )}
            </span>
          </header>
          <Markdown text={section.body} chapterKey={chapter.key} className="prose prose-card" />
          {selected && !readOnly && (
            <>
              <Tooltip content="Add a section above (Cmd/Ctrl + Shift + Enter)" side="top">
                <Button variant="primary" className="gcard-add is-above" aria-label="Add a section above" onClick={() => void addSectionAbove(section.ref)}>
                  <Plus size={12} />
                </Button>
              </Tooltip>
              <Tooltip content="Add a section below (Cmd/Ctrl + Enter)" side="bottom">
                <Button variant="primary" className="gcard-add is-below" aria-label="Add a section below" onClick={() => void addSection(section.ref, false)}>
                  <Plus size={12} />
                </Button>
              </Tooltip>
            </>
          )}
        </>
      )}
    </article>
  );
}, sameCard);

function ChildSlot({ parentRef }: { parentRef: string }) {
  return (
    <button type="button" className="gslot" aria-label="Add a subsection" onClick={() => void addSection(parentRef, true)}>
      <Plus size={12} aria-hidden="true" />
      Add a subsection
      <span className="ui-kbd" aria-hidden="true">
        ⌘ →
      </span>
    </button>
  );
}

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
  const settled = useRef(false);
  const [resized, setResized] = useState(0);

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
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = settled.current && !reduce ? 'smooth' : 'auto';
    settled.current = true;
    const cols = [...root.querySelectorAll<HTMLElement>('.gcol')];
    const targets = alignmentTargets(spec, selectedRef);

    cols.forEach((col, depth) => {
      const refs = targets.get(depth);
      const waiting = refs ? null : col.querySelector<HTMLElement>('.gslot');
      const cards = waiting
        ? [waiting]
        : (refs ?? []).map((ref) => document.getElementById(cardDomId(ref))).filter((el): el is HTMLElement => el !== null);
      if (cards.length === 0) {
        if (!selectedRef) col.scrollTo({ top: (col.querySelector<HTMLElement>('.gcard')?.offsetTop ?? 0) - 12, behavior });
        return;
      }
      const top = cards[0].offsetTop;
      const last = cards[cards.length - 1];
      const bottom = last.offsetTop + last.offsetHeight;
      const fits = bottom - top <= col.clientHeight - 24;
      col.scrollTo({ top: Math.max(0, fits ? (top + bottom) / 2 - col.clientHeight / 2 : top - 12), behavior });
    });

    const own = selected ? cols[selected.depth] : undefined;
    if (own) root.scrollTo({ left: Math.max(0, own.offsetLeft - (root.clientWidth - own.offsetWidth) / 2), behavior });
  }, [spec, selectedRef, selected, editingRef, scrollNonce, contentsOpen, marginOpen, resized]);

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
            <div key={column.depth} className="gcol" data-depth={column.depth}>
              {column.groups.map((group) => (
                <div key={group.key} className="ggroup">
                  {group.label && <div className="ggroup-label">{group.label}</div>}
                  {group.preamble && (
                    <article
                      className="gcard gpreamble"
                      data-light={!selected ? 'lineage' : sent ? (sent.has(group.chapterKey) ? 'within' : 'far') : selected.chapterKey === group.chapterKey ? 'lineage' : 'far'}
                      title={readOnly ? undefined : 'The chapter’s opening text, before its first heading. Double-click to edit it in the chapter’s raw text.'}
                      onDoubleClick={() => {
                        if (readOnly) return;
                        window.getSelection()?.removeAllRanges();
                        openRawChapter(group.chapterKey);
                      }}
                    >
                      <Markdown text={group.preamble} chapterKey={group.chapterKey} className="prose prose-card" />
                    </article>
                  )}
                  {group.parentRef === null && group.sections.length === 0 && !readOnly && (
                    <button type="button" className="gadd-first" onClick={() => void addFirstSection(group.chapterKey)}>
                      <Plus size={12} /> Add a section
                    </button>
                  )}
                  {group.sections.map((section) => {
                    const chapter = spec.chapterByKey.get(section.chapterKey);
                    if (!chapter) return null;
                    const sectionRuns = runsByRef.get(section.ref);
                    const light: CardLight = !selected
                      ? 'lineage'
                      : sent && section.ref !== selected.ref
                        ? sent.has(section.ref)
                          ? 'within'
                          : 'far'
                        : (lights.get(section.ref) ?? 'far');
                    return (
                      <Card
                        key={section.ref}
                        section={section}
                        chapter={chapter}
                        light={light}
                        editor={!readOnly && editingRef === section.ref ? (editSession?.actor ?? null) : null}
                        readOnly={readOnly}
                        runCount={sectionRuns?.length ?? 0}
                        runActive={sectionRuns?.some(isActive) ?? false}
                        dragging={gestures.dragRef === section.ref}
                        drop={gestures.dropRef === section.ref ? gestures.dropMark : null}
                        dropParent={gestures.parentRef === section.ref}
                        onHeadPointerDown={gestures.onHeadPointerDown}
                      />
                    );
                  })}
                  {group.slot && <ChildSlot parentRef={group.slot} />}
                </div>
              ))}
            </div>
          ))}
        </div>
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
