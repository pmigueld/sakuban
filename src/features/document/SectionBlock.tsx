import { memo } from 'react';
import { ArrowDown, ArrowUp, CornerDownRight, IndentDecrease, IndentIncrease, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Chapter, type RunStatus, SECTION_STATUSES, Section } from '../../core';
import {
  addSection,
  addSectionAbove,
  askAboutChapter,
  openMargin,
  removeSection,
  reorderSection,
  select,
  setStatus,
  shiftLevel,
  startEditing,
} from '../../store/actions';
import { plural } from '../../lib/format';
import { getState } from '../../store/store';
import { RUN_STATUS_LABEL } from '../../lib/runs';
import { IconButton } from '../../ui/Button';
import { confirm } from '../../ui/confirm';
import { Menu, type MenuItem } from '../../ui/Menu';
import { shortcutKey, shortcutKeys } from '../shell/shortcuts';
import { InlineMarkdown, Markdown } from './Markdown';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { SectionIncomingBadge } from '../incoming/Incoming';
import { DraftEditor } from './DraftEditor';
import { sectionActionsMenu } from './sectionActions';

export function sectionDomId(ref: string): string {
  return `sec:${ref}`;
}

export type SectionMark = 'selected' | 'lineage' | 'within' | null;

interface SectionBlockProps {
  section: Section;
  chapter: Chapter;
  mark: SectionMark;
  dim: boolean;
  editor: EditSessionActor | null;
  readOnly: boolean;
  runCount: number;
  runStatus: RunStatus | null;
}

const INTERACTIVE =
  'a, button, input, textarea, select, [role="menu"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-slot="tooltip-content"]';

export function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE) !== null;
}

async function confirmRemoveSection(section: Section): Promise<void> {
  const { backlinks, runs } = getState();
  const beneath = section.childIds.length > 0 ? ' and everything beneath it' : '';
  const linking = backlinks.get(section.ref)?.length ?? 0;
  const recorded = runs.filter((run) => run.sectionRef === section.ref).length;
  const after = [
    linking > 0 ? `${plural(linking, 'section')} ${linking === 1 ? 'links' : 'link'} to it and will point at nothing.` : null,
    recorded > 0
      ? `Its ${plural(recorded, 'run')} ${recorded === 1 ? 'stays' : 'stay'} in the record and ${recorded === 1 ? 'is' : 'are'} listed under the section again when Undo brings it back.`
      : null,
    'Undo brings it back.',
  ]
    .filter((sentence) => sentence !== null)
    .join(' ');
  const confirmed = await askAboutChapter(section.chapterKey, () =>
    confirm({
      title: 'Delete this section?',
      body: `This removes "${section.title}"${beneath} from ${section.chapterKey}.md. ${after}`,
      confirmLabel: 'Delete section',
      danger: true,
    })
  );
  if (confirmed) await removeSection(section.ref);
}

export function sectionMenu(section: Section): MenuItem[] {
  const ref = section.ref;
  return [
    { label: 'Add section above', icon: <Plus size={14} />, hint: shortcutKeys('add-above'), onSelect: () => void addSectionAbove(ref) },
    { label: 'Add section below', icon: <Plus size={14} />, hint: shortcutKeys('add-below'), onSelect: () => void addSection(ref, false) },
    { label: 'Add subsection', icon: <CornerDownRight size={14} />, hint: shortcutKeys('add-subsection'), disabled: section.level >= 6, onSelect: () => void addSection(ref, true) },
    { label: 'Move up', icon: <ArrowUp size={14} />, hint: shortcutKeys('move-up'), separated: true, onSelect: () => void reorderSection(ref, 'up') },
    { label: 'Move down', icon: <ArrowDown size={14} />, hint: shortcutKeys('move-down'), onSelect: () => void reorderSection(ref, 'down') },
    { label: 'Promote', icon: <IndentDecrease size={14} />, disabled: section.level <= 1, onSelect: () => void shiftLevel(ref, -1) },
    { label: 'Demote', icon: <IndentIncrease size={14} />, disabled: section.level >= 6, onSelect: () => void shiftLevel(ref, 1) },
    ...SECTION_STATUSES.map(
      (status, index): MenuItem => ({
        label: `Mark ${status}`,
        icon: <span className="ui-dot" data-status={status} />,
        separated: index === 0,
        hint: section.status === status ? 'current' : undefined,
        onSelect: () => void setStatus(ref, section.status === status ? null : status),
      })
    ),
    {
      label: 'Delete section',
      icon: <Trash2 size={14} />,
      danger: true,
      separated: true,
      onSelect: () => void confirmRemoveSection(section),
    },
  ];
}

export const SectionBlock = memo(function SectionBlock({
  section,
  chapter,
  mark,
  dim,
  editor,
  readOnly,
  runCount,
  runStatus,
}: SectionBlockProps) {
  const editing = editor !== null;
  const selected = mark === 'selected';
  const countLabel = plural(runCount, 'run');
  const statusLabel = runStatus && RUN_STATUS_LABEL[runStatus].toLowerCase();
  const Heading = `h${Math.min(section.level, 6)}` as 'h1';
  const classes = ['sec', mark ? `is-${mark}` : '', dim ? 'is-dim' : ''].filter(Boolean).join(' ');

  return (
    <section
      id={sectionDomId(section.ref)}
      data-ref={section.ref}
      data-editing={editing || undefined}
      className={classes}
      tabIndex={-1}
      aria-label={selected ? section.title : undefined}
      aria-current={selected ? 'true' : undefined}
      onClick={(event) => {
        if (isInteractive(event.target) || window.getSelection()?.toString()) return;
        if (mark !== 'selected') select(section.ref);
      }}
      onDoubleClick={(event) => {
        if (readOnly || editing || isInteractive(event.target)) return;
        window.getSelection()?.removeAllRanges();
        startEditing(section.ref);
      }}
    >
      {editor ? (
        <DraftEditor actor={editor} place="page" level={section.level} chapterKey={chapter.key} />
      ) : (
        <>
          <div className="sec-head">
            <Heading className={`sec-title h${Math.min(section.level, 6)}`}>
              <InlineMarkdown text={section.title} chapterKey={chapter.key} />
            </Heading>
            <div className="sec-meta">
              <SectionIncomingBadge sectionRef={section.ref} place="page" />
              {section.status && (
                <span className="inline-flex items-center gap-1.5" title={`Status: ${section.status}`}>
                  <span className="ui-dot" data-status={section.status} />
                  <span className="status-word">{section.status}</span>
                </span>
              )}
              {runStatus && (
                <button
                  type="button"
                  className="sec-runs"
                  title={`${countLabel}, ${statusLabel}. Show this section's runs.`}
                  onClick={() => {
                    select(section.ref);
                    openMargin('runs');
                  }}
                >
                  <span className="ui-dot" data-run={runStatus} />
                  {countLabel} · {statusLabel}
                </button>
              )}
              {selected && !readOnly && (
                <>
                  <span className="sec-keys" aria-hidden="true">
                    <span className="key-hint">
                      <span className="ui-kbd">{shortcutKey('edit')}</span>Edit
                    </span>
                    <span className="key-hint">
                      <span className="ui-kbd">{shortcutKey('run')}</span>Run
                    </span>
                    <span className="key-hint">
                      <span className="ui-kbd">{shortcutKey('more')}</span>More
                    </span>
                  </span>
                  <div className="sec-actions">
                    <IconButton
                      label="Run this section"
                      tooltip="Run this section (R)"
                      aria-keyshortcuts={shortcutKey('run')}
                      size="sm"
                      onClick={() => {
                        select(section.ref);
                        openMargin('runs');
                      }}
                    >
                      <Play size={14} />
                    </IconButton>
                    <IconButton
                      label="Edit this section"
                      tooltip="Edit (Enter)"
                      aria-keyshortcuts={shortcutKey('edit')}
                      size="sm"
                      onClick={() => startEditing(section.ref)}
                    >
                      <Pencil size={14} />
                    </IconButton>
                    <Menu
                      label="More actions"
                      trigger={<MoreHorizontal size={15} />}
                      items={sectionMenu(section)}
                      controller={sectionActionsMenu}
                      triggerKeyShortcuts={shortcutKey('more')}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
          <Markdown text={section.body} chapterKey={chapter.key} />
        </>
      )}
    </section>
  );
});
