import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Chapter, Section, getLineage, getSection } from '../../core';
import { askAboutChapter, createChapter, deleteChapter, dismissLegacy, importLegacy, renameChapter, select } from '../../store/actions';
import { pendingLegacy } from '../../lib/legacy';
import { plural } from '../../lib/format';
import { useApp } from '../../store/store';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { Button, IconButton } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { Menu } from '../../ui/Menu';
import { confirm } from '../../ui/confirm';
import { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel } from '../../ui/Tree';

function titleSection(chapter: Chapter): Section | null {
  const first = chapter.sections[0];
  return first && first.level === 1 && first.title === chapter.title ? first : null;
}

interface Outline {
  section: Section;
  children: Outline[];
}

interface ChapterOutline {
  chapter: Chapter;
  title: Section | null;
  value: string;
  roots: Outline[];
  branches: string[];
}

function outlineOf(chapter: Chapter): ChapterOutline {
  const title = titleSection(chapter);
  const nodes = new Map<string, Outline>();
  for (const section of chapter.sections) {
    if (section !== title) nodes.set(section.id, { section, children: [] });
  }
  const roots: Outline[] = [];
  for (const node of nodes.values()) {
    const parent = node.section.parentId ? nodes.get(node.section.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const branches = [...nodes.values()].filter((node) => node.children.length > 0).map((node) => node.section.ref);
  return { chapter, title, value: title?.ref ?? `chapter:${chapter.key}`, roots, branches };
}

type Runs = ReturnType<typeof groupRunsByRef>;

interface OutlineContext {
  selectedRef: string | null;
  viewRef: string | null;
  lineage: Set<string>;
  runs: Runs;
}

function Outlines({ nodes, context }: { nodes: Outline[]; context: OutlineContext }) {
  return nodes.map(({ section, children }) => {
    const sectionRuns = context.runs.get(section.ref);
    return (
      <TreeItem key={section.ref} value={section.ref} label={section.title}>
        <TreeItemLabel
          data-lineage={context.lineage.has(section.ref)}
          data-here={context.viewRef === section.ref && context.selectedRef !== section.ref}
        >
          <span className="min-w-0 flex-1 truncate" title={section.ref}>
            {section.title}
          </span>
          {sectionRuns && sectionRuns.length > 0 && (
            <span className="contents-count" title={`${sectionRuns.length} run${sectionRuns.length === 1 ? '' : 's'}`}>
              {sectionRuns.some(isActive) && <span className="ui-dot" data-run="running" />}
              {sectionRuns.length}
            </span>
          )}
          {section.status && <span className="ui-dot" data-status={section.status} title={section.status} />}
        </TreeItemLabel>
        {children.length > 0 && (
          <TreeGroup>
            <Outlines nodes={children} context={context} />
          </TreeGroup>
        )}
      </TreeItem>
    );
  });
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
  const navRef = useRef<HTMLElement>(null);

  const runsByRef = useMemo(() => groupRunsByRef(runs), [runs]);
  const outlines = useMemo(() => spec.chapters.map(outlineOf), [spec]);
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
  const context: OutlineContext = { selectedRef, viewRef, lineage, runs: runsByRef };

  const expanded = outlines.flatMap((outline) =>
    closed[outline.chapter.key] ? outline.branches : [outline.value, ...outline.branches]
  );

  useEffect(() => {
    navRef.current?.querySelector('[data-slot="tree-label"][data-selected]')?.scrollIntoView({ block: 'nearest' });
  }, [selectedRef]);

  return (
    <nav ref={navRef} className="toc on-chrome" aria-label="Contents">
      <div className="flex items-center justify-between px-3 pb-1 pt-3">
        <span className="ui-label">Contents</span>
        {!readOnly && (
          <IconButton size="sm" label="New chapter" onClick={() => setAdding(true)}>
            <Plus size={14} />
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <Tree
          aria-label="Chapters and sections"
          value={selectedRef}
          onValueChange={(value) => {
            const own = outlines.find((outline) => outline.title === null && outline.value === value);
            const ref = own ? own.chapter.sections[0]?.ref : value;
            if (ref && getSection(spec, ref)) select(ref, { scroll: true });
          }}
          expanded={expanded}
          onExpandedChange={(next) =>
            setClosed((previous) => {
              const updated = { ...previous };
              for (const outline of outlines) updated[outline.chapter.key] = !next.includes(outline.value);
              return updated;
            })
          }
          activation="manual"
          expandOnPress={false}
        >
          {outlines.map(({ chapter, title, value, roots }) => {
            const open = !closed[chapter.key];
            const titleRuns = title ? runsByRef.get(title.ref) : undefined;
            const titleSelected = title !== null && selectedRef === title.ref;
            const inside = selected?.chapterKey === chapter.key && !titleSelected;
            const here = !titleSelected && ((title !== null && viewRef === title.ref) || (!open && hereChapter === chapter.key));
            const isRenaming = renaming?.key === chapter.key;
            return (
              <TreeItem key={chapter.key} value={value} label={chapter.title} className="contents-chapter">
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
                  <TreeItemLabel
                    className="contents-chapter-label"
                    title={chapter.path}
                    data-lineage={inside}
                    data-here={here}
                  >
                    <TreeItemIndicator>
                      <ChevronRight size={13} aria-hidden="true" />
                    </TreeItemIndicator>
                    <span className="min-w-0 flex-1 truncate">{chapter.title}</span>
                    {titleRuns && titleRuns.length > 0 && (
                      <span className="contents-count">
                        {titleRuns.some(isActive) && <span className="ui-dot" data-run="running" />}
                        {titleRuns.length}
                      </span>
                    )}
                    {title?.status && <span className="ui-dot" data-status={title.status} title={title.status} />}
                  </TreeItemLabel>
                )}

                {!readOnly && !isRenaming && (
                  <span className="contents-actions">
                    <Menu
                      label={`Actions for ${chapter.title}`}
                      trigger={<MoreHorizontal size={14} />}
                      triggerClassName="contents-menu"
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
                          },
                        },
                      ]}
                    />
                  </span>
                )}

                <TreeGroup>
                  <Outlines nodes={roots} context={context} />
                </TreeGroup>
              </TreeItem>
            );
          })}
        </Tree>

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
