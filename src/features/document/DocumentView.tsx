import { useEffect, useMemo, useRef, useState } from 'react';
import { FileCode2, Plus } from 'lucide-react';
import { Chapter, compileContext, getDescendants, getLineage, getSection } from '../../core';
import { addFirstSection, createChapter, openRawChapter } from '../../store/actions';
import { getState, setState, useApp } from '../../store/store';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { Seal } from '../shell/Seal';
import { Markdown } from './Markdown';
import { SectionBlock, sectionDomId, type SectionMark } from './SectionBlock';
import { RawChapterEditor } from './SectionEditor';

function EmptyWorkspace({ specDir }: { specDir: string }) {
  const [title, setTitle] = useState('');
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <Seal className="mx-auto mb-5 !h-11 !w-11" />
      <h1 className="font-serif text-2xl font-semibold text-ink">Start the specification</h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-2">
        There are no chapters in <code className="rounded bg-code px-1 py-0.5 text-[12px]">{specDir}/</code> yet. Each chapter is a markdown
        file; together they read as one document.
      </p>
      <form
        className="mt-6 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void createChapter(title);
        }}
      >
        <input className="field" placeholder="Title of the first chapter" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        <button type="submit" className="btn btn-primary" disabled={!title.trim()}>
          Create
        </button>
      </form>
    </div>
  );
}

interface ChapterBlockProps {
  chapter: Chapter;
  readOnly: boolean;
  raw: boolean;
  children: React.ReactNode;
}

function ChapterBlock({ chapter, readOnly, raw, children }: ChapterBlockProps) {
  return (
    <article className="chapter" data-chapter={chapter.key}>
      <div className="chapter-rule">
        <span title={`${chapter.path}`}>{chapter.path}</span>
        {!readOnly && (
          <span className="chapter-actions">
            <button
              type="button"
              className="icon-btn !h-6 !w-6"
              title={raw ? 'Close the raw text' : 'Edit this chapter as raw text'}
              aria-label="Edit this chapter as raw text"
              aria-pressed={raw}
              onClick={() => openRawChapter(raw ? null : chapter.key)}
            >
              <FileCode2 size={13} />
            </button>
          </span>
        )}
      </div>
      {raw ? (
        <RawChapterEditor chapterKey={chapter.key} initial={chapter.content} baseHash={chapter.hash} />
      ) : (
        <>
          {chapter.preamble && (
            <div className="px-14 pb-2">
              <Markdown text={chapter.preamble} chapterKey={chapter.key} />
            </div>
          )}
          {children}
          {chapter.sections.length === 0 && !readOnly && (
            <div className="px-14 py-2">
              <button type="button" className="btn btn-sm" onClick={() => void addFirstSection(chapter.key)}>
                <Plus size={13} /> Add a section
              </button>
            </div>
          )}
        </>
      )}
    </article>
  );
}

/**
 * The specification as one continuous page: every chapter in order, each section a block that can
 * be selected, edited in place, and lit or dimmed according to the context it belongs to.
 */
export function DocumentView({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const info = useApp((s) => s.info);
  const selectedRef = useApp((s) => s.selectedRef);
  const editingRef = useApp((s) => s.editingRef);
  const rawChapterKey = useApp((s) => s.rawChapterKey);
  const scrollNonce = useApp((s) => s.scrollNonce);
  const contextHighlight = useApp((s) => s.contextHighlight);
  const scope = useApp((s) => s.scope);
  const runs = useApp((s) => s.runs);
  const scroller = useRef<HTMLDivElement>(null);

  const selected = getSection(spec, selectedRef);

  const marks = useMemo(() => {
    const map = new Map<string, SectionMark>();
    if (!selected) return map;
    for (const step of getLineage(spec, selected)) {
      if (step.kind === 'section') map.set(step.section.ref, 'lineage');
    }
    for (const below of getDescendants(spec, selected)) map.set(below.ref, 'within');
    map.set(selected.ref, 'selected');
    return map;
  }, [spec, selected]);

  // With context highlighting on, everything a model would not be sent recedes.
  const lit = useMemo(() => {
    if (!contextHighlight || !selected) return null;
    const context = compileContext(spec, selected.ref, scope);
    return context ? new Set(context.includedRefs) : null;
  }, [contextHighlight, spec, selected, scope]);

  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);

  useEffect(() => {
    if (scrollNonce === 0 || !selectedRef) return;
    const box = scroller.current;
    if (!box) return;
    const offset = () => {
      const el = document.getElementById(sectionDomId(selectedRef));
      return el ? el.getBoundingClientRect().top - box.getBoundingClientRect().top : null;
    };
    const first = offset();
    // Leave the section where it is when its heading is already comfortably in view.
    if (first === null || (first >= 0 && first < box.clientHeight * 0.6)) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // A short hop glides; a jump across the document lands at once rather than scrolling for seconds.
    const near = Math.abs(first) < box.clientHeight * 1.5;
    box.scrollTo({ top: box.scrollTop + first - 72, behavior: near && !reduce ? 'smooth' : 'auto' });
  }, [scrollNonce, selectedRef]);

  // Report the section at the top of the view, so the contents column can show where the reader is.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const limit = box.getBoundingClientRect().top + 96;
      let current: string | null = null;
      // Only the chapter crossing the top edge is examined, so off-screen chapters are never laid out for this.
      for (const chapter of box.querySelectorAll<HTMLElement>('article.chapter')) {
        const rect = chapter.getBoundingClientRect();
        if (rect.bottom < limit) continue;
        if (rect.top > limit) break;
        for (const el of chapter.querySelectorAll<HTMLElement>('section[data-ref]')) {
          if (el.getBoundingClientRect().top > limit) break;
          current = el.dataset.ref ?? null;
        }
        break;
      }
      if (getState().viewRef !== current) setState({ viewRef: current });
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      box.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [spec]);

  return (
    <div ref={scroller} className="doc-scroll" tabIndex={-1}>
      <div className="sheet">
        {spec.chapters.length === 0 && <EmptyWorkspace specDir={info?.specDir ?? 'spec'} />}
        {spec.chapters.map((chapter) => (
          <ChapterBlock key={chapter.key} chapter={chapter} readOnly={readOnly} raw={rawChapterKey === chapter.key}>
            {chapter.sections.map((section) => {
              const sectionRuns = runsByRef.get(section.ref);
              return (
                <SectionBlock
                  key={section.ref}
                  section={section}
                  chapter={chapter}
                  mark={marks.get(section.ref) ?? null}
                  dim={lit !== null && !lit.has(section.ref)}
                  editing={!readOnly && editingRef === section.ref}
                  readOnly={readOnly}
                  runCount={sectionRuns?.length ?? 0}
                  runActive={sectionRuns?.some(isActive) ?? false}
                />
              );
            })}
          </ChapterBlock>
        ))}
      </div>
    </div>
  );
}
