import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Chapter, Section, getLineage, getSection } from '../../core';
import { createChapter, deleteChapter, dismissLegacy, importLegacy, renameChapter, select } from '../../store/actions';
import { pendingLegacy } from '../../lib/legacy';
import { plural } from '../../lib/format';
import { useApp } from '../../store/store';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { Menu } from '../shell/Menu';

/** The chapter's opening heading stands for the chapter itself, so it is not listed twice. */
function titleSection(chapter: Chapter): Section | null {
  const first = chapter.sections[0];
  return first && first.level === 1 && first.title === chapter.title ? first : null;
}

interface RowProps {
  section: Section;
  indent: number;
  selected: boolean;
  lineage: boolean;
  here: boolean;
  runCount: number;
  runActive: boolean;
}

function SectionRow({ section, indent, selected, lineage, here, runCount, runActive }: RowProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <button
      ref={ref}
      type="button"
      className="toc-row"
      data-selected={selected}
      data-lineage={lineage}
      data-here={here}
      style={{ paddingLeft: `${1.55 + indent * 0.85}rem` }}
      title={section.ref}
      onClick={() => select(section.ref, { scroll: true })}
    >
      <span className="min-w-0 flex-1 truncate">{section.title}</span>
      {section.status && <span className="dot" data-status={section.status} title={section.status} />}
      {runCount > 0 && (
        <span className="toc-count inline-flex items-center gap-1" title={`${runCount} run${runCount === 1 ? '' : 's'}`}>
          {runActive && <span className="dot" data-run="running" />}
          {runCount}
        </span>
      )}
    </button>
  );
}

/** The contents column: every chapter in order, each opening to its outline. */
export function Contents({ readOnly }: { readOnly: boolean }) {
  const spec = useApp((s) => s.spec);
  const selectedRef = useApp((s) => s.selectedRef);
  const viewRef = useApp((s) => s.viewRef);
  const runs = useApp((s) => s.runs);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [renaming, setRenaming] = useState<{ key: string; path: string } | null>(null);
  const [legacy, setLegacy] = useState(() => pendingLegacy(localStorage));

  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);
  const selected = getSection(spec, selectedRef);
  const lineage = useMemo(() => {
    const refs = new Set<string>();
    if (selected) {
      for (const step of getLineage(spec, selected)) {
        if (step.kind === 'section') refs.add(step.section.ref);
      }
    }
    return refs;
  }, [spec, selected]);
  const hereChapter = viewRef ? viewRef.slice(0, viewRef.indexOf('#')) : null;

  return (
    <nav className="contents on-chrome" aria-label="Contents">
      <div className="flex items-center justify-between px-3 pb-1 pt-3">
        <span className="label">Contents</span>
        {!readOnly && (
          <button type="button" className="icon-btn !h-6 !w-6" title="New chapter" aria-label="New chapter" onClick={() => setAdding(true)}>
            <Plus size={14} />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {spec.chapters.map((chapter) => {
          const lead = titleSection(chapter);
          const open = !closed[chapter.key];
          const baseDepth = lead ? 1 : 0;
          const leadRuns = lead ? runsByRef.get(lead.ref) : undefined;
          const chapterSelected = lead !== null && selectedRef === lead.ref;
          return (
            <div key={chapter.key} className="mt-1">
              {renaming?.key === chapter.key ? (
                <form
                  className="px-1 py-0.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameChapter(chapter.key, renaming.path);
                    setRenaming(null);
                  }}
                >
                  <input
                    className="field !h-7 font-mono !text-[12px]"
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
                <div className="group/row relative flex items-center">
                  <button
                    type="button"
                    className="icon-btn !h-6 !w-5 shrink-0"
                    aria-label={open ? `Collapse ${chapter.title}` : `Expand ${chapter.title}`}
                    aria-expanded={open}
                    onClick={() => setClosed((value) => ({ ...value, [chapter.key]: open }))}
                  >
                    <ChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
                  </button>
                  <button
                    type="button"
                    className="toc-row toc-chapter !pl-1"
                    data-selected={chapterSelected}
                    data-here={hereChapter === chapter.key && !open}
                    title={chapter.path}
                    onClick={() => {
                      const first = lead ?? chapter.sections[0];
                      if (first) select(first.ref, { scroll: true });
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                    {lead?.status && <span className="dot" data-status={lead.status} title={lead.status} />}
                    {leadRuns && leadRuns.length > 0 && (
                      <span className="toc-count inline-flex items-center gap-1">
                        {leadRuns.some(isActive) && <span className="dot" data-run="running" />}
                        {leadRuns.length}
                      </span>
                    )}
                  </button>
                  {!readOnly && (
                    <span className="absolute right-0 top-0.5 rounded-md bg-chrome opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
                      <Menu
                        label={`Actions for ${chapter.title}`}
                        trigger={<MoreHorizontal size={14} />}
                        triggerClassName="icon-btn !h-6 !w-6"
                        items={[
                          {
                            label: 'Rename file',
                            icon: <Pencil size={14} />,
                            onSelect: () => setRenaming({ key: chapter.key, path: chapter.path }),
                          },
                          {
                            label: 'Delete chapter',
                            icon: <Trash2 size={14} />,
                            danger: true,
                            separated: true,
                            onSelect: () => {
                              if (window.confirm(`Delete ${chapter.path}? The file is removed from disk.`)) void deleteChapter(chapter.key);
                            },
                          },
                        ]}
                      />
                    </span>
                  )}
                </div>
              )}

              {open &&
                chapter.sections
                  .filter((section) => section !== lead)
                  .map((section) => {
                    const sectionRuns = runsByRef.get(section.ref);
                    return (
                      <SectionRow
                        key={section.ref}
                        section={section}
                        indent={Math.max(0, section.depth - baseDepth)}
                        selected={selectedRef === section.ref}
                        lineage={lineage.has(section.ref)}
                        here={viewRef === section.ref && selectedRef !== section.ref}
                        runCount={sectionRuns?.length ?? 0}
                        runActive={sectionRuns?.some(isActive) ?? false}
                      />
                    );
                  })}
            </div>
          );
        })}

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
            <input
              className="field !h-7 !text-[12.5px]"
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
        <div className="m-2 rounded-lg border border-chrome-rule p-2.5 text-[12px] leading-snug text-chrome-ink-2">
          <p>
            This browser still holds “{legacy.title}” from the earlier card version of Sakuban ({plural(Object.keys(legacy.cards).length, 'card')}).
          </p>
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                if (await importLegacy()) setLegacy(null);
              }}
            >
              Import as a chapter
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm !text-chrome-ink-2"
              onClick={() => {
                dismissLegacy();
                setLegacy(null);
              }}
            >
              Not now
            </button>
          </div>
        </div>
      )}
    </nav>
  );
}
