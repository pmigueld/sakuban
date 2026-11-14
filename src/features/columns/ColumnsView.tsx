import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Play, Plus } from 'lucide-react';
import { Chapter, Section, compileContext, getAncestors, getSection, sectionSource } from '../../core';
import { addSection, openMargin, select, setLayout, startEditing } from '../../store/actions';
import { useApp } from '../../store/store';
import { CardLight, alignmentTargets, buildColumns, cardLights } from '../../lib/columns';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { InlineMarkdown, Markdown } from '../document/Markdown';
import { isInteractive, sectionMenu } from '../document/SectionBlock';
import { SectionEditor } from '../document/SectionEditor';
import { Menu } from '../shell/Menu';

function cardDomId(ref: string): string {
  return `card:${ref}`;
}

interface CardProps {
  section: Section;
  chapter: Chapter;
  light: CardLight;
  editing: boolean;
  readOnly: boolean;
  runCount: number;
  runActive: boolean;
}

/**
 * One section as a card: its heading and its own body. How brightly it is drawn says how it
 * relates to the selection, which is the whole point of the layout.
 */
const Card = memo(function Card({ section, chapter, light, editing, readOnly, runCount, runActive }: CardProps) {
  const selected = light === 'selected';
  return (
    <article
      id={cardDomId(section.ref)}
      data-ref={section.ref}
      data-light={light}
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
      {editing ? (
        <SectionEditor sectionRef={section.ref} chapterKey={chapter.key} initial={sectionSource(chapter, section)} />
      ) : (
        <>
          <header className="gcard-head">
            <h3 className="gcard-title">
              <InlineMarkdown text={section.title} chapterKey={chapter.key} />
            </h3>
            <span className="gcard-meta">
              {section.status && <span className="dot" data-status={section.status} title={`Status: ${section.status}`} />}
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
                  {runActive && <span className="dot" data-run="running" />}
                  {runCount}
                </button>
              )}
              {selected && !readOnly && (
                <span className="gcard-actions">
                  <button type="button" className="icon-btn" title="Run this section (R)" aria-label="Run this section" onClick={() => openMargin('runs')}>
                    <Play size={13} />
                  </button>
                  <button type="button" className="icon-btn" title="Edit (Enter)" aria-label="Edit this section" onClick={() => startEditing(section.ref)}>
                    <Pencil size={13} />
                  </button>
                  <Menu label="More actions" trigger={<MoreHorizontal size={14} />} items={sectionMenu(section)} />
                </span>
              )}
            </span>
          </header>
          <Markdown text={section.body} chapterKey={chapter.key} className="prose prose-card" />
          {selected && !readOnly && (
            <>
              <button
                type="button"
                className="gcard-add is-below"
                title="Add a section below (Cmd/Ctrl + Enter)"
                aria-label="Add a section below"
                onClick={() => void addSection(section.ref, false)}
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                className="gcard-add is-child"
                title="Add a subsection (Cmd/Ctrl + Right)"
                aria-label="Add a subsection"
                onClick={() => void addSection(section.ref, true)}
              >
                <Plus size={12} />
              </button>
            </>
          )}
        </>
      )}
    </article>
  );
});

/**
 * The specification as a tree of cards, after Gingko Writer: one column per depth, columns edge to
 * edge, sibling cards stacked without gaps. Selecting a card brings its parent, itself and its
 * subsections into line across the columns, so the path through the tree reads left to right.
 */
export function ColumnsView({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const editingRef = useApp((s) => s.editingRef);
  const runs = useApp((s) => s.runs);
  const contextHighlight = useApp((s) => s.contextHighlight);
  const scope = useApp((s) => s.scope);
  const scrollNonce = useApp((s) => s.scrollNonce);
  const contentsOpen = useApp((s) => s.contentsOpen);
  const marginOpen = useApp((s) => s.marginOpen);
  const canvas = useRef<HTMLDivElement>(null);
  const settled = useRef(false);
  const [resized, setResized] = useState(0);

  const columns = useMemo(() => buildColumns(spec), [spec]);
  const lights = useMemo(() => cardLights(spec, selectedRef), [spec, selectedRef]);
  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);
  const selected = getSection(spec, selectedRef);
  const trail = useMemo(() => (selected ? [...getAncestors(spec, selected), selected] : []), [spec, selected]);

  // With context highlighting on, light follows what a model would be sent instead of the tree.
  const sent = useMemo(() => {
    if (!contextHighlight || !selected) return null;
    const context = compileContext(spec, selected.ref, scope);
    return context ? new Set(context.includedRefs) : null;
  }, [contextHighlight, spec, selected, scope]);

  // Bring the selection's parent, the selection and its subsections to the middle of their columns.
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
      const cards = (refs ?? []).map((ref) => document.getElementById(cardDomId(ref))).filter((el): el is HTMLElement => el !== null);
      if (cards.length === 0) {
        // Nothing selected: start every column at its first card. Otherwise leave an unrelated column alone.
        if (!selectedRef) col.scrollTo({ top: (col.querySelector<HTMLElement>('.gcard')?.offsetTop ?? 0) - 12, behavior });
        return;
      }
      const top = cards[0].offsetTop;
      const last = cards[cards.length - 1];
      const bottom = last.offsetTop + last.offsetHeight;
      // Centre the block; one taller than the column starts at its top instead.
      const fits = bottom - top <= col.clientHeight - 24;
      col.scrollTo({ top: Math.max(0, fits ? (top + bottom) / 2 - col.clientHeight / 2 : top - 12), behavior });
    });

    const own = selected ? cols[selected.depth] : undefined;
    if (own) root.scrollTo({ left: Math.max(0, own.offsetLeft - (root.clientWidth - own.offsetWidth) / 2), behavior });
  }, [spec, selectedRef, selected, editingRef, scrollNonce, contentsOpen, marginOpen, resized]);

  // A resized window changes what "the middle" is, so line everything up again.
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

  if (spec.sections.length === 0) {
    return (
      <div className="gcanvas grid place-items-center">
        <div className="max-w-sm px-6 text-center text-[13.5px] leading-relaxed text-ink-2">
          There are no sections to lay out yet.
          <div className="mt-3">
            <button type="button" className="btn" onClick={() => setLayout('page')}>
              Start in the document view
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="gcanvas-frame">
      {trail.length > 0 && (
        <nav className="gtrail" aria-label="Path to the selected section">
          {trail.map((section, index) => (
            <span key={section.ref} className="inline-flex min-w-0 items-center">
              {index > 0 && <ChevronRight size={11} className="shrink-0 opacity-60" />}
              <button type="button" className="gtrail-item" aria-current={index === trail.length - 1 ? 'true' : undefined} onClick={() => select(section.ref)}>
                {section.title}
              </button>
            </span>
          ))}
        </nav>
      )}
      <div ref={canvas} className="gcanvas" tabIndex={-1}>
        {columns.map((column) => (
          <div key={column.depth} className="gcol" data-depth={column.depth}>
            {column.groups.map((group) => (
              <div key={group.key} className="ggroup">
                {group.label && <div className="ggroup-label">{group.label}</div>}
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
                      editing={!readOnly && editingRef === section.ref}
                      readOnly={readOnly}
                      runCount={sectionRuns?.length ?? 0}
                      runActive={sectionRuns?.some(isActive) ?? false}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
