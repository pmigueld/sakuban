import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range, type VirtualItem } from '@tanstack/react-virtual';
import { useActorRef } from '@xstate/react';
import { ChevronRight, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Chapter, Run, getSection } from '../../core';
import { askAboutChapter, createChapter, deleteChapter, dismissLegacy, importLegacy, renameChapter, select } from '../../store/actions';
import { pendingLegacy } from '../../lib/legacy';
import { plural } from '../../lib/format';
import { useApp } from '../../store/store';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { Button, IconButton } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { Menu } from '../../ui/Menu';
import { confirm } from '../../ui/confirm';
import { buildContentsRows, type ContentsChapterRow, type ContentsRow, type ContentsSectionRow } from './contentsRows';
import { contentsMoveMachine } from './moveMachine';

const OVERSCAN = 8;
const ROW_ESTIMATE = 30;
const INDENT = 0.85;

function focusedRowKey(): string | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  const row = active instanceof Element ? active.closest<HTMLElement>('[data-contents-key]') : null;
  return row?.dataset.contentsKey ?? null;
}

function RunBadge({ runs }: { runs: readonly Run[] }) {
  return (
    <span className="contents-count" title={`${runs.length} run${runs.length === 1 ? '' : 's'}`}>
      {runs.some(isActive) && <span className="ui-dot" data-run="running" />}
      {runs.length}
    </span>
  );
}

interface ItemProps {
  row: ContentsRow;
  index: number;
  tabIndex: number;
  readOnly: boolean;
  renaming: { key: string; path: string } | null;
  setRenaming: (next: { key: string; path: string } | null) => void;
  onClick: (event: MouseEvent<HTMLElement>, row: ContentsRow) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, row: ContentsRow, index: number) => void;
  onFocus: (row: ContentsRow) => void;
  onToggle: (chapterKey: string, open: boolean) => void;
  onRename: (chapter: Chapter) => void;
  onDelete: (chapter: Chapter) => void;
}

const CHAPTER_STYLE = { '--tree-level': 1 } as CSSProperties;

function ChapterItem({ row, index, tabIndex, readOnly, renaming, setRenaming, onClick, onKeyDown, onFocus, onToggle, onRename, onDelete }: ItemProps & { row: ContentsChapterRow }) {
  const { chapter, title, open, selected } = row;
  const isRenaming = renaming?.key === chapter.key;
  return (
    <div
      role="treeitem"
      data-slot="tree-item"
      id={row.itemId}
      aria-labelledby={row.labelId}
      aria-level={1}
      aria-posinset={row.posinset}
      aria-setsize={row.setsize}
      aria-expanded={row.branch ? open : undefined}
      aria-selected={selected}
      data-level="1"
      data-branch={row.branch ? '' : undefined}
      data-expanded={row.branch && open ? '' : undefined}
      data-selected={selected || undefined}
      tabIndex={tabIndex}
      className="contents-chapter"
      style={CHAPTER_STYLE}
      onClick={(event) => onClick(event, row)}
      onKeyDown={(event) => onKeyDown(event, row, index)}
      onFocus={() => onFocus(row)}
    >
      {isRenaming ? (
        <form
          className="contents-rename"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            void renameChapter(chapter.key, renaming.path);
            setRenaming(null);
          }}
        >
          <Input
            size="sm"
            mono
            value={renaming.path}
            aria-label="Chapter file name"
            autoFocus
            onChange={(event) => setRenaming({ key: chapter.key, path: event.target.value })}
            onBlur={() => setRenaming(null)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setRenaming(null);
            }}
          />
        </form>
      ) : (
        <span
          className="contents-chapter-label"
          title={chapter.path}
          data-lineage={String(row.inside)}
          data-here={String(row.here)}
          data-slot="tree-label"
          id={row.labelId}
          data-level="1"
          data-branch={row.branch ? '' : undefined}
          data-expanded={row.branch && open ? '' : undefined}
          data-selected={selected || undefined}
        >
          {row.branch && (
            <span
              data-slot="tree-indicator"
              aria-hidden="true"
              data-level="1"
              data-branch=""
              data-expanded={open ? '' : undefined}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(chapter.key, !open);
              }}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
          {row.runs && row.runs.length > 0 && <RunBadge runs={row.runs} />}
          {title?.status && <span className="ui-dot" data-status={title.status} title={title.status} />}
        </span>
      )}

      {!readOnly && !isRenaming && (
        <span className="contents-actions">
          <Menu
            label={`Actions for ${chapter.title}`}
            trigger={<MoreHorizontal size={14} />}
            triggerClassName="contents-menu"
            items={[
              { label: 'Rename file', icon: <Pencil size={14} />, onSelect: () => onRename(chapter) },
              {
                label: 'Delete chapter',
                icon: <Trash2 size={14} />,
                danger: true,
                separated: true,
                onSelect: () => onDelete(chapter),
              },
            ]}
          />
        </span>
      )}
    </div>
  );
}

function SectionItem({ row, index, tabIndex, onClick, onKeyDown, onFocus }: Pick<ItemProps, 'index' | 'tabIndex' | 'onClick' | 'onKeyDown' | 'onFocus'> & { row: ContentsSectionRow }) {
  const { section, branch, selected } = row;
  return (
    <div
      role="treeitem"
      data-slot="tree-item"
      id={row.itemId}
      aria-labelledby={row.labelId}
      aria-level={row.level}
      aria-posinset={row.posinset}
      aria-setsize={row.setsize}
      aria-selected={selected}
      data-level={String(row.level)}
      data-branch={branch ? '' : undefined}
      data-expanded={branch ? '' : undefined}
      data-selected={selected || undefined}
      tabIndex={tabIndex}
      style={{ '--tree-level': row.level } as CSSProperties}
      onClick={(event) => onClick(event, row)}
      onKeyDown={(event) => onKeyDown(event, row, index)}
      onFocus={() => onFocus(row)}
    >
      <span
        data-lineage={String(row.lineage)}
        data-here={String(row.here)}
        data-slot="tree-label"
        id={row.labelId}
        data-level={String(row.level)}
        data-branch={branch ? '' : undefined}
        data-expanded={branch ? '' : undefined}
        data-selected={selected || undefined}
      >
        <span className="min-w-0 flex-1 truncate" title={section.ref}>
          {section.title}
        </span>
        {row.runs && row.runs.length > 0 && <RunBadge runs={row.runs} />}
        {section.status && <span className="ui-dot" data-status={section.status} title={section.status} />}
      </span>
    </div>
  );
}

export function Contents({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const viewRef = useApp((s) => (s.view === 'document' && s.layout === 'page' ? s.viewRef : null));
  const runs = useApp((s) => s.runs);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [renaming, setRenaming] = useState<{ key: string; path: string } | null>(null);
  const [legacy, setLegacy] = useState(() => pendingLegacy(localStorage));
  const [focused, setFocused] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [windowed, setWindowed] = useState<boolean | null>(null);
  const focusedRef = useRef<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typing = useRef({ query: '', last: '', stepping: false, timer: 0 });

  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);
  const model = useMemo(() => buildContentsRows(spec, selectedRef, viewRef, closed, runsByRef), [spec, selectedRef, viewRef, closed, runsByRef]);
  const modelRef = useRef(model);
  modelRef.current = model;
  const rows = model.rows;
  const stop = focused !== null && model.indexOfValue.has(focused) ? focused : rows[0]?.value ?? null;

  const pinned = useMemo(() => {
    const indexes = new Set<number>();
    const add = (value: string | null) => {
      const index = value === null ? undefined : model.indexOfValue.get(value);
      if (index !== undefined) indexes.add(index);
    };
    add(selectedRef);
    add(focused);
    add(anchor);
    add(stop);
    if (renaming) {
      const index = model.chapterIndexOfKey.get(renaming.key);
      if (index !== undefined) indexes.add(index);
    }
    return indexes;
  }, [model, selectedRef, focused, anchor, stop, renaming]);

  const rangeExtractor = useMemo(
    () => (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      for (const index of pinned) indexes.add(index);
      const key = focusedRowKey();
      const active = key === null ? undefined : modelRef.current.rowIndex.get(key);
      if (active !== undefined) indexes.add(active);
      return [...indexes].sort((a, b) => a - b);
    },
    [pinned]
  );

  const getScrollElement = useCallback(() => scroll.current, []);
  const estimateSize = useCallback(() => ROW_ESTIMATE, []);
  const getItemKey = useCallback((index: number) => model.rows[index].key, [model]);

  const virtualizer = useVirtualizer({
    count: rows.length,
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
    const box = scroll.current;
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

  const [moveLogic] = useState(() =>
    contentsMoveMachine.provide({
      actions: {
        scrollByIndex: ({ context }) => {
          const target = context.target;
          if (target) virtualizerRef.current.scrollToIndex(target.index, { align: 'auto' });
        },
      },
    })
  );
  const move = useActorRef(moveLogic);

  useEffect(() => {
    if (focused !== null && !model.indexOfValue.has(focused)) {
      setFocused(null);
      setAnchor(null);
      focusedRef.current = null;
    }
  }, [model, focused]);

  useEffect(() => {
    if (anchor === null) return;
    const timer = window.setTimeout(() => setAnchor(null), 1000);
    return () => window.clearTimeout(timer);
  }, [anchor]);

  const position = useCallback((index: number): { start: number; size: number } | null => {
    const item = virtualizerRef.current.measurementsCache[index];
    return item ? { start: item.start, size: item.size } : null;
  }, []);

  const itemAt = useCallback(
    (index: number): HTMLElement | null => scroll.current?.querySelector<HTMLElement>(`[data-contents-row="${index}"] [role="treeitem"]`) ?? null,
    []
  );

  const focusRow = useCallback(
    (index: number) => {
      const row = modelRef.current.rows[index];
      if (!row) return;
      if (focusedRef.current !== row.value) setAnchor(focusedRef.current);
      focusedRef.current = row.value;
      setFocused(row.value);
      const box = scroll.current;
      if (!box) return;
      const element = itemAt(index);
      if (element) element.focus();
      move.send({ type: 'MOVE', target: { box, index, focus: true, position } });
    },
    [itemAt, move, position]
  );

  const setChapterOpen = useCallback((chapterKey: string, open: boolean) => {
    setClosed((previous) => ({ ...previous, [chapterKey]: !open }));
  }, []);

  const selectRow = useCallback(
    (row: ContentsRow) => {
      const ref = row.kind === 'chapter' ? (row.chapter.sections[0]?.ref ?? null) : row.section.ref;
      if (ref && getSection(spec, ref)) select(ref, { scroll: true });
    },
    [spec]
  );

  const search = useCallback(
    (fromIndex: number, key: string): boolean => {
      if (key.length !== 1) return false;
      const state = typing.current;
      window.clearTimeout(state.timer);
      state.timer = window.setTimeout(() => {
        state.query = '';
        state.last = '';
        state.stepping = false;
      }, 500);
      const char = key.toLowerCase();
      state.stepping = char === state.last && (state.stepping || state.query.length === 1);
      state.last = char;
      state.query += char;
      const labels = modelRef.current.rows.map((row) => row.label.toLowerCase());
      const scan = (prefix: string, start: number): number => {
        for (let step = 0; step < labels.length; step++) {
          const at = (((start + step) % labels.length) + labels.length) % labels.length;
          if (labels[at].startsWith(prefix)) return at;
        }
        return -1;
      };
      const start = state.query.length === 1 || state.stepping ? fromIndex + 1 : fromIndex;
      let found = state.stepping ? scan(state.query, Math.max(fromIndex, 0)) : scan(state.query, start);
      if (found === -1 && state.stepping) found = scan(char, fromIndex + 1);
      if (found === -1) return false;
      focusRow(found);
      return true;
    },
    [focusRow]
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>, row: ContentsRow, index: number) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('button, input, [role="menu"], [role="menuitem"]')) return;
      const count = modelRef.current.rows.length;
      let handled = true;
      switch (event.key) {
        case 'ArrowDown':
          focusRow(Math.min(count - 1, index + 1));
          break;
        case 'ArrowUp':
          focusRow(Math.max(0, index - 1));
          break;
        case 'Home':
          focusRow(0);
          break;
        case 'End':
          focusRow(count - 1);
          break;
        case 'ArrowRight': {
          const next = modelRef.current.rows[index + 1];
          const child = next?.kind === 'section' && next.level > row.level ? next : null;
          if (row.kind === 'chapter') {
            if (!row.branch) break;
            if (!row.open) setChapterOpen(row.chapter.key, true);
            else if (child) focusRow(index + 1);
          } else if (row.branch && child) {
            focusRow(index + 1);
          }
          break;
        }
        case 'ArrowLeft':
          if (row.kind === 'chapter') {
            if (row.branch && row.open) setChapterOpen(row.chapter.key, false);
          } else {
            const parent = modelRef.current.parentIndex.get(row.value);
            if (parent !== undefined) focusRow(parent);
          }
          break;
        case 'Enter':
        case ' ':
          selectRow(row);
          break;
        case '*':
          if (row.kind === 'chapter') setClosed({});
          break;
        default:
          handled = search(index, event.key);
      }
      if (handled) event.preventDefault();
    },
    [focusRow, search, selectRow, setChapterOpen]
  );

  const onClick = useCallback(
    (event: MouseEvent<HTMLElement>, row: ContentsRow) => {
      if (event.target instanceof Element && event.target.closest('button, input, [role="menu"], [role="menuitem"], .contents-actions')) return;
      selectRow(row);
    },
    [selectRow]
  );

  const onFocus = useCallback((row: ContentsRow) => {
    focusedRef.current = row.value;
    setFocused(row.value);
    setAnchor(null);
  }, []);

  useEffect(() => {
    if (windowed !== true || totalSize === 0) return;
    const snapshot = move.getSnapshot();
    if (!snapshot.matches('waiting') || snapshot.context.target === null) return;
    move.send({ type: 'MOVE', target: { ...snapshot.context.target, position } });
  }, [totalSize, windowed, move, position]);

  useEffect(() => {
    if (windowed === null || selectedRef === null) return;
    const index = modelRef.current.indexOfValue.get(selectedRef);
    if (index === undefined) return;
    const box = scroll.current;
    if (!box) return;
    if (windowed) {
      move.send({ type: 'MOVE', target: { box, index, focus: false, position } });
      return;
    }
    box.querySelector(`[data-contents-row="${index}"] [data-slot="tree-label"][data-selected]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedRef, windowed, move]);

  const requestDelete = useCallback((chapter: Chapter) => {
    void askAboutChapter(chapter.key, () =>
      confirm({
        title: 'Delete this chapter?',
        body: `${chapter.path} is removed from disk.`,
        confirmLabel: 'Delete chapter',
        danger: true,
      })
    ).then((confirmed) => {
      if (confirmed) return deleteChapter(chapter.key);
    });
  }, []);

  const requestRename = useCallback((chapter: Chapter) => setRenaming({ key: chapter.key, path: chapter.path }), []);

  const virtual = windowed === true;
  const items: Array<VirtualItem | { index: number; key: string; start: number }> = virtual
    ? virtualizer.getVirtualItems()
    : rows.map((row, index) => ({ index, key: row.key, start: 0 }));

  return (
    <nav className="toc on-chrome" aria-label="Contents">
      <div className="flex items-center justify-between px-3 pb-1 pt-3">
        <span className="ui-label">Contents</span>
        {!readOnly && (
          <IconButton size="sm" label="New chapter" onClick={() => setAdding(true)}>
            <Plus size={14} />
          </IconButton>
        )}
      </div>

      <div ref={scroll} className="contents-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <div
          ref={list}
          role="tree"
          aria-label="Chapters and sections"
          data-slot="tree"
          className={virtual ? 'contents-list is-windowed' : 'contents-list'}
          style={virtual ? { height: totalSize } : undefined}
        >
          {windowed === null
            ? null
            : items.map((item) => {
                const row = rows[item.index];
                const at = item.index;
                const tabIndex = row.value === stop ? 0 : -1;
                return (
                  <div
                    key={row.key}
                    data-index={at}
                    data-contents-row={at}
                    data-contents-key={row.key}
                    role="none"
                    ref={virtual ? virtualizer.measureElement : undefined}
                    className="contents-row"
                    style={{ paddingInlineStart: `${(row.level - 1) * INDENT}rem`, ...(virtual ? { transform: `translateY(${item.start}px)` } : {}) }}
                  >
                    {row.kind === 'chapter' ? (
                      <ChapterItem
                        row={row}
                        index={at}
                        tabIndex={tabIndex}
                        readOnly={readOnly}
                        renaming={renaming}
                        setRenaming={setRenaming}
                        onClick={onClick}
                        onKeyDown={onKeyDown}
                        onFocus={onFocus}
                        onToggle={setChapterOpen}
                        onRename={requestRename}
                        onDelete={requestDelete}
                      />
                    ) : (
                      <SectionItem row={row} index={at} tabIndex={tabIndex} onClick={onClick} onKeyDown={onKeyDown} onFocus={onFocus} />
                    )}
                  </div>
                );
              })}
        </div>

        {adding && (
          <form
            className="mt-2 px-1"
            onSubmit={(event) => {
              event.preventDefault();
              void createChapter(newTitle);
              setNewTitle('');
              setAdding(false);
            }}
          >
            <Input
              size="sm"
              placeholder="Chapter title"
              aria-label="New chapter title"
              value={newTitle}
              autoFocus
              onChange={(event) => setNewTitle(event.target.value)}
              onBlur={() => {
                if (!newTitle.trim()) setAdding(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setNewTitle('');
                  setAdding(false);
                }
              }}
            />
          </form>
        )}
      </div>

      {legacy && !readOnly && (
        <div className="contents-legacy">
          <p>
            This browser still holds “{legacy.title}” from the earlier card version of Sakuban ({plural(Object.keys(legacy.cards).length, 'card')}).
          </p>
          <div className="mt-2 flex gap-1.5">
            <Button
              size="sm"
              onClick={async () => {
                if (await importLegacy()) setLegacy(null);
              }}
            >
              Import as a chapter
            </Button>
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                dismissLegacy();
                setLegacy(null);
              }}
            >
              Not now
            </Button>
          </div>
        </div>
      )}
    </nav>
  );
}
