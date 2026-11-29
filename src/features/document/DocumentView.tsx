import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range, type VirtualItem } from '@tanstack/react-virtual';
import { useActorRef } from '@xstate/react';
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
import { buildDocumentRows, viewRefFromRows, type DocumentRow } from './documentRows';
import { documentRevealMachine, READING_LINE } from './revealMachine';

const OVERSCAN = 4;
const ROW_ESTIMATE = 140;

type ChapterSession = Extract<EditSession, { what: 'chapter' }>;

function ChapterRule({ chapter, readOnly, raw, first }: { chapter: Chapter; readOnly: boolean; raw: ChapterSession | null; first: boolean }) {
  return (
    <article className="chapter" data-chapter={chapter.key} data-first={first || undefined}>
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
    </article>
  );
}

const ChapterRuleRow = memo(ChapterRule);

const PreambleRow = memo(function PreambleRow({ text, chapterKey }: { text: string; chapterKey: string }) {
  return (
    <div className="px-14 pb-2">
      <Markdown text={text} chapterKey={chapterKey} />
    </div>
  );
});

const EmptyChapterRow = memo(function EmptyChapterRow({ chapterKey }: { chapterKey: string }) {
  return (
    <div className="px-14 py-2">
      <Button size="sm" onClick={() => void addFirstSection(chapterKey)}>
        <Plus size={13} /> Add a section
      </Button>
    </div>
  );
});

function focusedRowKey(): string | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  const row = active instanceof Element ? active.closest<HTMLElement>('[data-doc-key]') : null;
  return row?.dataset.docKey ?? null;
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
  const list = useRef<HTMLDivElement>(null);
  const [windowed, setWindowed] = useState<boolean | null>(null);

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

  const model = useMemo(
    () => buildDocumentRows(spec, readOnly, rawSession ? rawChapterKey : null),
    [spec, readOnly, rawSession, rawChapterKey]
  );
  const modelRef = useRef(model);
  modelRef.current = model;

  const pinned = useMemo(() => {
    const indexes = new Set<number>();
    for (const ref of [selectedRef, editingRef]) {
      const index = ref === null ? undefined : model.sectionIndex.get(ref);
      if (index !== undefined) indexes.add(index);
    }
    if (model.rawIndex !== null) indexes.add(model.rawIndex);
    return indexes;
  }, [model, selectedRef, editingRef]);

  const rangeExtractor = useMemo(
    () => (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      for (const index of pinned) indexes.add(index);
      const key = focusedRowKey();
      const focused = key === null ? undefined : modelRef.current.rowIndex.get(key);
      if (focused !== undefined) indexes.add(focused);
      return [...indexes].sort((a, b) => a - b);
    },
    [pinned]
  );

  const getScrollElement = useCallback(() => scroller.current, []);
  const estimateSize = useCallback(() => ROW_ESTIMATE, []);
  const getItemKey = useCallback((index: number) => model.rows[index].key, [model]);

  const virtualizer = useVirtualizer({
    count: model.rows.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    overscan: OVERSCAN,
    rangeExtractor,
    enabled: windowed === true,
  });
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;
  const totalSize = windowed === true ? virtualizer.getTotalSize() : 0;

  const windowedRef = useRef<boolean | null>(null);
  const widthRef = useRef(0);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const decide = () => {
      if (windowedRef.current === true) return;
      const laidOut = typeof document !== 'undefined' && document.documentElement.clientHeight > 0;
      const next = box.clientHeight > 0 || laidOut;
      windowedRef.current = next;
      setWindowed(next);
    };
    const remeasure = () => {
      const current = virtualizerRef.current;
      current.measure();
      current.getVirtualItems();
      for (const element of current.elementsCache.values()) current.measureElement(element);
    };
    const update = () => {
      decide();
      if (windowedRef.current !== true) return;
      const width = (list.current ?? box).clientWidth;
      if (width !== 0 && width !== widthRef.current) {
        widthRef.current = width;
        remeasure();
      }
    };
    decide();
    widthRef.current = (list.current ?? box).clientWidth;
    const observer = new ResizeObserver(update);
    observer.observe(box);
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  const [revealLogic] = useState(() =>
    documentRevealMachine.provide({
      actions: {
        scrollByIndex: ({ context }) => {
          const target = context.target;
          if (!target) return;
          const offset = virtualizerRef.current.getOffsetForIndex(target.index, 'start')?.[0];
          if (offset === undefined) return;
          if (target.behavior === 'smooth') target.box.scrollTo({ top: offset, behavior: 'smooth' });
          else target.box.scrollTop = offset;
        },
      },
    })
  );
  const reveal = useActorRef(revealLogic);

  useEffect(() => {
    if (windowed === null || scrollNonce === 0 || !selectedRef) return;
    const box = scroller.current;
    if (!box) return;
    const index = modelRef.current.sectionIndex.get(selectedRef);
    if (index === undefined) return;
    const height = box.clientHeight;
    if (height <= 0) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const element = windowed
      ? box.querySelector<HTMLElement>(`[data-doc-row="${index}"]`)
      : document.getElementById(sectionDomId(selectedRef));
    const first = element ? element.getBoundingClientRect().top - box.getBoundingClientRect().top : null;
    if (first !== null && first >= 0 && first < height * 0.6) return;
    const near = first !== null && Math.abs(first) < height * 1.5;
    if (windowed) {
      reveal.send({ type: 'REVEAL', target: { box, index, behavior: near && !reduce ? 'smooth' : 'auto' } });
      return;
    }
    if (first === null) return;
    box.scrollTo({ top: box.scrollTop + first - READING_LINE, behavior: near && !reduce ? 'smooth' : 'auto' });
  }, [scrollNonce, selectedRef, windowed, reveal]);

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    if (windowed) {
      const root = list.current;
      if (!root) return;
      const measure = () => {
        frame = 0;
        const limit = box.getBoundingClientRect().top + 96 - root.getBoundingClientRect().top;
        const current = viewRefFromRows(modelRef.current, (index) => virtualizerRef.current.measurementsCache[index], limit);
        if (getState().viewRef !== current) setState({ viewRef: current });
      };
      const onScroll = () => {
        if (!frame) frame = requestAnimationFrame(measure);
      };
      frame = requestAnimationFrame(measure);
      box.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        box.removeEventListener('scroll', onScroll);
        if (frame) cancelAnimationFrame(frame);
      };
    }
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
    frame = requestAnimationFrame(measure);
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      box.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [spec, windowed, totalSize]);

  const renderRow = (row: DocumentRow): React.ReactNode => {
    switch (row.kind) {
      case 'rule': {
        const chapter = spec.chapterByKey.get(row.chapterKey);
        if (!chapter) return null;
        return <ChapterRuleRow chapter={chapter} readOnly={readOnly} raw={rawSession && rawChapterKey === row.chapterKey ? rawSession : null} first={row.first} />;
      }
      case 'preamble':
        return <PreambleRow text={row.text} chapterKey={row.chapterKey} />;
      case 'empty':
        return <EmptyChapterRow chapterKey={row.chapterKey} />;
      case 'raw': {
        const chapter = spec.chapterByKey.get(row.chapterKey);
        if (!chapter || !rawSession) return null;
        return <RawChapterEditor actor={rawSession.actor} changedOnDisk={chapter.hash !== rawSession.baseHash} />;
      }
      case 'section': {
        const section = spec.sectionByRef.get(row.ref);
        const chapter = spec.chapterByKey.get(row.chapterKey);
        if (!section || !chapter) return null;
        const sectionDots = dots.get(section.ref);
        return (
          <SectionBlock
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
      }
    }
  };

  const virtual = windowed === true;
  const items: VirtualItem[] | Array<{ index: number; key: string; start: number }> = virtual
    ? virtualizer.getVirtualItems()
    : model.rows.map((row, index) => ({ index, key: row.key, start: 0 }));

  return (
    <SpecProvider spec={spec}>
      <div ref={scroller} className="doc-scroll" tabIndex={-1}>
        <div className="sheet">
          <div ref={list} className={virtual ? 'doc-list is-windowed' : 'doc-list'} style={virtual ? { height: totalSize } : undefined}>
            {windowed === null
              ? null
              : items.map((item) => (
                  <div
                    key={item.key}
                    data-index={item.index}
                    data-doc-row={item.index}
                    data-doc-key={item.key}
                    ref={virtual ? virtualizer.measureElement : undefined}
                    className="doc-row"
                    style={virtual ? { transform: `translateY(${item.start}px)` } : undefined}
                  >
                    {renderRow(model.rows[item.index])}
                  </div>
                ))}
          </div>
          <IncomingNewChapters readOnly={readOnly} place="page" />
        </div>
      </div>
    </SpecProvider>
  );
}
