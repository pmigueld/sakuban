import { useEffect, useMemo, useRef } from 'react';
import { FileCode2, Plus } from 'lucide-react';
import { Chapter, compileContext, getDescendants, getLineage, getSection } from '../../core';
import { addFirstSection, openRawChapter } from '../../store/actions';
import { getState, setState, useApp, type EditSession } from '../../store/store';
import { SpecProvider } from '../../store/specContext';
import { sectionRunDots } from '../../lib/runs';
import { Button, IconButton } from '../../ui/Button';
import { ChapterIncoming, IncomingNewChapters } from '../incoming/Incoming';
import { Markdown } from './Markdown';
import { SectionBlock, sectionDomId, type SectionMark } from './SectionBlock';
import { RawChapterEditor } from './RawChapterEditor';

function ChapterBlock({ chapter, readOnly, raw, children }: { chapter: Chapter; readOnly: boolean; raw: Extract<EditSession, { what: 'chapter' }> | null; children: React.ReactNode }) {
  return (
    <article className="chapter" data-chapter={chapter.key}>
      <div className="chapter-rule">
        <span title={`${chapter.path}`}>{chapter.path}</span>
        <ChapterIncoming path={chapter.path} readOnly={readOnly} />
        {!readOnly && (
          <span className="chapter-actions">
            <IconButton
              label="Edit this chapter as raw text"
              tooltip={raw ? 'Save and close the raw text' : 'Edit this chapter as raw text'}
              size="sm"
              pressed={raw !== null}
              onClick={() => openRawChapter(raw ? null : chapter.key)}
            >
              <FileCode2 size={13} />
            </IconButton>
          </span>
        )}
      </div>
      {raw ? (
        <RawChapterEditor actor={raw.actor} changedOnDisk={chapter.hash !== raw.baseHash} />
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
              <Button size="sm" onClick={() => void addFirstSection(chapter.key)}>
                <Plus size={13} /> Add a section
              </Button>
            </div>
          )}
        </>
      )}
    </article>
  );
}

export function DocumentView({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const editingRef = useApp((s) => s.editingRef);
  const editSession = useApp((s) => s.editSession);
  const rawChapterKey = useApp((s) => s.rawChapterKey);
  const rawSession = editSession?.what === 'chapter' ? editSession : null;
  const scrollNonce = useApp((s) => s.scrollNonce);
  const contextHighlight = useApp((s) => s.contextHighlight);
  const scope = useApp((s) => s.scope);
  const dots = useApp((s) => sectionRunDots(s.runs));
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

  const lit = useMemo(() => {
    if (!contextHighlight || !selected) return null;
    const context = compileContext(spec, selected.ref, scope);
    return context ? new Set(context.includedRefs) : null;
  }, [contextHighlight, spec, selected, scope]);


  useEffect(() => {
    if (scrollNonce === 0 || !selectedRef) return;
    const box = scroller.current;
    if (!box) return;
    const offset = () => {
      const el = document.getElementById(sectionDomId(selectedRef));
      return el ? el.getBoundingClientRect().top - box.getBoundingClientRect().top : null;
    };
    const first = offset();
    if (first === null || (first >= 0 && first < box.clientHeight * 0.6)) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const near = Math.abs(first) < box.clientHeight * 1.5;
    box.scrollTo({ top: box.scrollTop + first - 72, behavior: near && !reduce ? 'smooth' : 'auto' });
  }, [scrollNonce, selectedRef]);

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const limit = box.getBoundingClientRect().top + 96;
      let current: string | null = null;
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
    <SpecProvider spec={spec}>
      <div ref={scroller} className="doc-scroll" tabIndex={-1}>
        <div className="sheet">
          {spec.chapters.map((chapter) => (
            <ChapterBlock key={chapter.key} chapter={chapter} readOnly={readOnly} raw={!readOnly && rawSession && rawChapterKey === chapter.key ? rawSession : null}>
              {chapter.sections.map((section) => {
                const sectionDots = dots.get(section.ref);
                return (
                  <SectionBlock
                    key={section.ref}
                    section={section}
                    chapter={chapter}
                    mark={marks.get(section.ref) ?? null}
                    dim={lit !== null && !lit.has(section.ref)}
                    editor={!readOnly && editingRef === section.ref ? (editSession?.actor ?? null) : null}
                    readOnly={readOnly}
                    runCount={sectionDots?.count ?? 0}
                    runStatus={sectionDots?.status ?? null}
                  />
                );
              })}
            </ChapterBlock>
          ))}
          <IncomingNewChapters readOnly={readOnly} place="page" />
        </div>
      </div>
    </SpecProvider>
  );
}
