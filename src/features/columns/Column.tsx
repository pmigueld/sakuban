import { defaultRangeExtractor, useVirtualizer, type Range, type VirtualItem } from '@tanstack/react-virtual';
import { useActorRef } from '@xstate/react';
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { GripVertical, MoreHorizontal, Pencil, Play, Plus } from 'lucide-react';
import { Chapter, Section, SpecWorkspace } from '../../core';
import { addFirstSection, addSection, addSectionAbove, openMargin, openRawChapter, select, startEditing } from '../../store/actions';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { CardLight } from '../../lib/columns';
import type { RunBadgeData } from '../../lib/runSelectors';
import { Button, IconButton } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { Tooltip } from '../../ui/Tooltip';
import { InlineMarkdown, Markdown } from '../document/Markdown';
import { isInteractive, sectionMenu } from '../document/SectionBlock';
import { ChapterIncoming, SectionIncomingBadge } from '../incoming/Incoming';
import { DraftEditor } from '../document/DraftEditor';
import { sectionActionsMenu } from '../document/sectionActions';
import { shortcutKey, shortcutKeys } from '../shell/shortcuts';
import { ALIGN_PASS_LIMIT, columnAlignMachine, type AlignRequest } from './alignMachine';
import { cardRowKey, columnRows, rowEstimate, type ColumnRow, type ColumnRowsInput } from './columnRows';
import { type DropMark } from './useCanvasGestures';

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
      tabIndex={-1}
      aria-label={selected ? section.title : undefined}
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
              <SectionIncomingBadge sectionRef={section.ref} place="card" />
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
                  <IconButton
                    size="sm"
                    label="Run this section"
                    tooltip="Run this section (R)"
                    aria-keyshortcuts={shortcutKey('run')}
                    onClick={() => openMargin('runs')}
                  >
                    <Play size={13} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    label="Edit this section"
                    tooltip="Edit (Enter)"
                    aria-keyshortcuts={shortcutKey('edit')}
                    onClick={() => startEditing(section.ref)}
                  >
                    <Pencil size={13} />
                  </IconButton>
                  <Menu
                    label="More actions"
                    trigger={<MoreHorizontal size={14} />}
                    items={sectionMenu(section)}
                    controller={sectionActionsMenu}
                    triggerKeyShortcuts={shortcutKey('more')}
                  />
                </span>
              )}
            </span>
          </header>
          {selected && !readOnly && (
            <div className="gcard-keys" aria-hidden="true">
              <span className="key-hint">
                <span className="ui-kbd">{shortcutKey('edit')}</span>Edit
              </span>
              <span className="key-hint">
                <span className="ui-kbd">{shortcutKey('run')}</span>Run
              </span>
              <span className="key-hint">
                <span className="ui-kbd">{shortcutKey('more')}</span>More
              </span>
            </div>
          )}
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
});

function ChildSlot({ parentRef }: { parentRef: string }) {
  return (
    <button type="button" className="gslot" aria-label="Add a subsection" onClick={() => void addSection(parentRef, true)}>
      <Plus size={12} aria-hidden="true" />
      Add a subsection
      <span className="ui-kbd" aria-hidden="true">
        {shortcutKeys('add-subsection')}
      </span>
    </button>
  );
}

export interface ColumnHandle {
  align(refs: string[] | null, resting: boolean, behavior: ScrollBehavior): void;
  readonly element: HTMLElement | null;
}

export interface ColumnGestures {
  dragRef: string | null;
  dropRef: string | null;
  dropMark: DropMark | null;
  parentRef: string | null;
  onHeadPointerDown: (ref: string, event: ReactPointerEvent<HTMLElement>) => void;
}

interface ColumnProps {
  column: ColumnRowsInput;
  spec: SpecWorkspace;
  readOnly: boolean;
  selected: Section | null;
  selectedRef: string | null;
  sent: Set<string> | null;
  lights: Map<string, CardLight>;
  runsByRef: Map<string, RunBadgeData>;
  editingRef: string | null;
  editor: EditSessionActor | null;
  gestures: ColumnGestures;
  resized: number;
  onReady: () => void;
  ref?: Ref<ColumnHandle>;
}

type ColumnMode = 'pending' | 'full' | 'windowed';

interface Box {
  top: number;
  bottom: number;
}

function centered(col: HTMLElement, top: number, bottom: number): number {
  const fits = bottom - top <= col.clientHeight - 24;
  return Math.max(0, fits ? (top + bottom) / 2 - col.clientHeight / 2 : top - 12);
}

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);

const OWNS_ITS_KEYS = [
  '[role="menu"]',
  '[role="menubar"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="tablist"]',
  '[role="tree"]',
  '[role="radiogroup"]',
  '[role="toolbar"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '.draft',
].join(', ');

function ownsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  if (target.isContentEditable === true || target.closest('[contenteditable]:not([contenteditable="false"])') !== null) return true;
  return target.closest(OWNS_ITS_KEYS) !== null;
}

export function Column({ column, spec, readOnly, selected, selectedRef, sent, lights, runsByRef, editingRef, editor, gestures, resized, onReady, ref }: ColumnProps) {
  const colRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<ColumnMode>('pending');
  const [focusRow, setFocusRow] = useState<string | null>(null);

  const rows = useMemo(() => columnRows(column, readOnly), [column, readOnly]);
  const indexByKey = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => map.set(row.key, index));
    return map;
  }, [rows]);
  const indexByRef = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => {
      if (row.kind === 'card') map.set(row.ref, index);
    });
    return map;
  }, [rows]);
  const slotIndex = useMemo(() => rows.findIndex((row) => row.kind === 'slot'), [rows]);
  const firstCardIndex = useMemo(() => rows.findIndex((row) => row.kind === 'card' || row.kind === 'preamble'), [rows]);

  const pinned = useMemo(() => {
    const indexes = new Set<number>();
    for (const candidate of [selectedRef, editingRef, gestures.dragRef]) {
      if (candidate === null) continue;
      const index = indexByKey.get(cardRowKey(candidate));
      if (index !== undefined) indexes.add(index);
    }
    if (focusRow !== null) {
      const index = indexByKey.get(focusRow);
      if (index !== undefined) indexes.add(index);
    }
    return [...indexes].sort((a, b) => a - b);
  }, [selectedRef, editingRef, gestures.dragRef, focusRow, indexByKey]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range);
      const extra = pinned.filter((index) => index >= 0 && index < range.count && !base.includes(index));
      return extra.length === 0 ? base : [...extra, ...base].sort((a, b) => a - b);
    },
    [pinned]
  );

  const padding = Math.round(window.innerHeight * 0.46);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => colRef.current,
    estimateSize: (index) => {
      const row = rows[index];
      return row ? rowEstimate(row) : 0;
    },
    getItemKey: (index) => rows[index]?.key ?? index,
    paddingStart: padding,
    paddingEnd: padding,
    overscan: 4,
    rangeExtractor,
  });

  const announced = useRef(false);
  useLayoutEffect(() => {
    const element = colRef.current;
    if (!element) return;
    setMode((current) => {
      if (current === 'windowed') return current;
      if (element.clientHeight > 0 || document.documentElement.clientHeight > 0) return 'windowed';
      return current === 'pending' ? 'full' : current;
    });
    if (!announced.current) {
      announced.current = true;
      onReady();
    }
  }, [resized, onReady]);

  useLayoutEffect(() => {
    const element = colRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      const current = colRef.current;
      if (!current) return;
      setMode((mode) => (mode === 'windowed' || current.clientHeight > 0 || document.documentElement.clientHeight > 0 ? 'windowed' : mode));
      const nextWidth = current.clientWidth;
      if (nextWidth === width || nextWidth === 0) return;
      width = nextWidth;
      virtualizer.measure();
      virtualizer.getVirtualItems();
      for (const item of virtualizer.elementsCache.values()) virtualizer.measureElement(item as HTMLElement);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualizer]);

  const boxOf = (index: number): Box | null => {
    const row = rows[index];
    const item = virtualizer.measurementsCache[index];
    if (!row || !item) return null;
    return { top: item.start + row.gap, bottom: item.start + item.size };
  };

  const neededIndexes = (request: AlignRequest): number[] => {
    const col = colRef.current;
    const targets =
      request.refs !== null
        ? request.refs.map((ref) => indexByRef.get(ref)).filter((index): index is number => index !== undefined).sort((a, b) => a - b)
        : slotIndex >= 0
          ? [slotIndex]
          : request.resting && firstCardIndex >= 0
            ? [firstCardIndex]
            : [];
    if (targets.length <= 1 || !col) return targets;
    const boxes = targets.map((index) => boxOf(index)).filter((box): box is Box => box !== null);
    if (boxes.length !== targets.length) return targets;
    const fits = Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)) <= col.clientHeight - 24;
    return fits ? targets : [targets[0]];
  };

  const measuredItem = (item: VirtualItem): boolean => {
    const element = virtualizer.elementsCache.get(item.key) as HTMLElement | undefined;
    return element !== undefined && element.isConnected && element.offsetHeight > 0 && Math.abs(element.offsetHeight - item.size) <= 0.5;
  };

  const mounted = (request: AlignRequest): boolean => {
    if (mode !== 'windowed') return true;
    virtualizer.getVirtualItems();
    return neededIndexes(request).every((index) => {
      const item = virtualizer.measurementsCache[index];
      return item !== undefined && measuredItem(item);
    });
  };

  const desiredTop = (request: AlignRequest): number | null => {
    const col = colRef.current;
    if (!col) return null;
    if (mode !== 'windowed') {
      if (request.refs !== null) {
        const cards = request.refs.map((ref) => document.getElementById(cardDomId(ref))).filter((element): element is HTMLElement => element !== null);
        if (cards.length > 0) {
          const last = cards[cards.length - 1];
          return centered(col, cards[0].offsetTop, last.offsetTop + last.offsetHeight);
        }
        return request.resting ? (col.querySelector<HTMLElement>('.gcard')?.offsetTop ?? 0) - 12 : null;
      }
      const waiting = col.querySelector<HTMLElement>('.gslot');
      if (waiting) return centered(col, waiting.offsetTop, waiting.offsetTop + waiting.offsetHeight);
      return request.resting ? (col.querySelector<HTMLElement>('.gcard')?.offsetTop ?? 0) - 12 : null;
    }
    if (request.refs !== null) {
      const boxes = request.refs.map((ref) => {
        const index = indexByRef.get(ref);
        return index === undefined ? null : boxOf(index);
      }).filter((box): box is Box => box !== null);
      if (boxes.length > 0) return centered(col, Math.min(...boxes.map((box) => box.top)), Math.max(...boxes.map((box) => box.bottom)));
      const first = firstCardIndex >= 0 ? boxOf(firstCardIndex) : null;
      return request.resting && first ? first.top - 12 : null;
    }
    if (slotIndex >= 0) {
      const slot = boxOf(slotIndex);
      if (slot) return centered(col, slot.top, slot.bottom);
    }
    const first = firstCardIndex >= 0 ? boxOf(firstCardIndex) : null;
    return request.resting && first ? first.top - 12 : null;
  };

  const lastWrite = useRef<{ wanted: number; after: number } | null>(null);

  const scroll = (request: AlignRequest & { passes: number }): void => {
    const col = colRef.current;
    if (!col) return;
    const top = desiredTop(request);
    if (top === null) return;
    const instant = request.passes > 0 || !mounted(request);
    col.scrollTo({ top, behavior: instant ? 'auto' : request.behavior });
    lastWrite.current = instant ? { wanted: top, after: col.scrollTop } : null;
  };

  const viewMeasured = (): boolean => virtualizer.getVirtualItems().every(measuredItem);

  const finished = (request: AlignRequest & { passes: number }): boolean => {
    const col = colRef.current;
    if (!col) return false;
    if (!mounted(request)) return false;
    const write = lastWrite.current;
    if (write !== null) {
      const stayed = Math.abs(col.scrollTop - write.after) <= 0.5;
      const short = Math.abs(write.wanted - write.after) > 0.5;
      const end = mode === 'windowed' ? Math.max(col.scrollHeight, virtualizer.getTotalSize()) : col.scrollHeight;
      const atEnd = col.scrollTop >= end - col.clientHeight - 0.5;
      if (stayed && short && atEnd && viewMeasured()) return true;
    }
    const top = desiredTop(request);
    if (top === null) return true;
    return (mode !== 'windowed' || viewMeasured()) && Math.abs(top - col.scrollTop) <= 0.5;
  };

  const latest = useRef({ scroll, mounted, finished });
  latest.current = { scroll, mounted, finished };

  const [logic] = useState(() =>
    columnAlignMachine.provide({
      actions: {
        scroll: ({ context }) => latest.current.scroll(context),
      },
      guards: {
        mounted: ({ event }) => event.type === 'ALIGN' && latest.current.mounted(event),
        finished: ({ context }) => context.passes >= ALIGN_PASS_LIMIT || latest.current.finished(context),
      },
    })
  );
  const actor = useActorRef(logic);

  useEffect(() => {
    const element = colRef.current;
    if (!element) return;
    const show = (snapshot: { value: unknown }) => {
      element.dataset.align = snapshot.value === 'settling' ? 'settling' : 'idle';
    };
    show(actor.getSnapshot());
    const subscription = actor.subscribe(show);
    return () => subscription.unsubscribe();
  }, [actor]);

  useEffect(() => {
    const element = colRef.current;
    if (!element) return;
    const interrupt = () => actor.send({ type: 'INTERRUPT' });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!SCROLL_KEYS.has(event.key) || ownsKeys(event.target)) return;
      interrupt();
    };
    element.addEventListener('wheel', interrupt, { passive: true });
    element.addEventListener('pointerdown', interrupt, { passive: true });
    element.addEventListener('touchstart', interrupt, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      element.removeEventListener('wheel', interrupt);
      element.removeEventListener('pointerdown', interrupt);
      element.removeEventListener('touchstart', interrupt);
      window.removeEventListener('keydown', onKey);
    };
  }, [actor]);

  const handle = useMemo<ColumnHandle>(
    () => ({
      align: (refs, resting, behavior) => actor.send({ type: 'ALIGN', refs, resting, behavior }),
      get element() {
        return colRef.current;
      },
    }),
    [actor]
  );
  useImperativeHandle(ref, () => handle, [handle]);

  const lightFor = (ref: string): CardLight => {
    if (!selected) return 'lineage';
    if (sent && ref !== selected.ref) return sent.has(ref) ? 'within' : 'far';
    return lights.get(ref) ?? 'far';
  };

  const preambleLight = (chapterKey: string): CardLight =>
    !selected ? 'lineage' : sent ? (sent.has(chapterKey) ? 'within' : 'far') : selected.chapterKey === chapterKey ? 'lineage' : 'far';

  const preambleRow = (chapterKey: string, text: string) => (
    <article
      className="gcard gpreamble"
      data-light={preambleLight(chapterKey)}
      title={readOnly ? undefined : 'The chapter’s opening text, before its first heading. Double-click to edit it in the chapter’s raw text.'}
      onDoubleClick={() => {
        if (readOnly) return;
        window.getSelection()?.removeAllRanges();
        openRawChapter(chapterKey);
      }}
    >
      <Markdown text={text} chapterKey={chapterKey} className="prose prose-card" />
    </article>
  );

  const sectionCard = (section: Section) => {
    const chapter = spec.chapterByKey.get(section.chapterKey);
    if (!chapter) return null;
    const sectionRuns = runsByRef.get(section.ref);
    return (
      <Card
        key={section.ref}
        section={section}
        chapter={chapter}
        light={lightFor(section.ref)}
        editor={!readOnly && editingRef === section.ref ? editor : null}
        readOnly={readOnly}
        runCount={sectionRuns?.count ?? 0}
        runActive={sectionRuns?.active ?? false}
        dragging={gestures.dragRef === section.ref}
        drop={gestures.dropRef === section.ref ? gestures.dropMark : null}
        dropParent={gestures.parentRef === section.ref}
        onHeadPointerDown={gestures.onHeadPointerDown}
      />
    );
  };

  const addFirst = (chapterKey: string) => (
    <button type="button" className="gadd-first" onClick={() => void addFirstSection(chapterKey)}>
      <Plus size={12} /> Add a section
    </button>
  );

  const rowContent = (row: ColumnRow) => {
    switch (row.kind) {
      case 'label':
        return (
          <div className="ggroup-label">
            {row.label}
            <ChapterIncoming path={row.label} readOnly={readOnly} />
          </div>
        );
      case 'preamble':
        return preambleRow(row.chapterKey, row.text);
      case 'add-first':
        return addFirst(row.chapterKey);
      case 'card':
        return sectionCard(row.section);
      case 'slot':
        return <ChildSlot parentRef={row.parentRef} />;
    }
  };

  const rowClass = (row: ColumnRow): string => {
    const classes = ['grow'];
    if ((row.kind === 'card' || row.kind === 'preamble') && row.first) classes.push('gcard-first');
    if ((row.kind === 'card' || row.kind === 'preamble') && row.last) classes.push('gcard-last');
    return classes.join(' ');
  };

  const focusKeyOf = (target: EventTarget | null): string | null =>
    target instanceof Element ? (target.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey ?? null) : null;

  return (
    <div
      ref={colRef}
      className={`gcol${mode === 'windowed' ? ' is-windowed' : ''}`}
      data-depth={column.depth}
      onFocus={(event) => setFocusRow(focusKeyOf(event.target))}
      onBlur={(event) => {
        const key = focusKeyOf(event.target);
        if (key !== null) setFocusRow((current) => (current === key ? null : current));
      }}
    >
      {mode === 'full' && (
        <>
          {column.groups.map((group) => (
            <div key={group.key} className="ggroup">
              {group.label && (
                <div className="ggroup-label">
                  {group.label}
                  <ChapterIncoming path={group.label} readOnly={readOnly} />
                </div>
              )}
              {group.preamble && preambleRow(group.chapterKey, group.preamble)}
              {group.parentRef === null && group.sections.length === 0 && !readOnly && addFirst(group.chapterKey)}
              {group.sections.map((section) => sectionCard(section))}
              {group.slot && <ChildSlot parentRef={group.slot} />}
            </div>
          ))}
        </>
      )}
      {mode === 'windowed' && (
        <div className="gwin" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <div
                key={row.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                data-row-key={row.key}
                className={rowClass(row)}
                style={{ top: item.start, paddingTop: row.gap }}
              >
                {rowContent(row)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
