import { memo } from 'react';
import { ArrowDown, ArrowUp, CornerDownRight, IndentDecrease, IndentIncrease, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Chapter, SECTION_STATUSES, Section, sectionSource } from '../../core';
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
import { IconButton } from '../../ui/Button';
import { confirm } from '../../ui/confirm';
import { Menu, type MenuItem } from '../../ui/Menu';
import { InlineMarkdown, Markdown } from './Markdown';
import { SectionEditor } from './SectionEditor';

export function sectionDomId(ref: string): string {
  return `sec:${ref}`;
}

export type SectionMark = 'selected' | 'lineage' | 'within' | null;

interface SectionBlockProps {
  section: Section;
  chapter: Chapter;
  mark: SectionMark;
  dim: boolean;
  editing: boolean;
  readOnly: boolean;
  runCount: number;
  runActive: boolean;
}

/** Controls and popups from the kit: a press on any of them must not select or edit the section. */
const INTERACTIVE =
  'a, button, input, textarea, select, [role="menu"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-slot="tooltip-content"]';

export function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE) !== null;
}

/** Asks before removing a section and everything beneath it; nothing is removed when the answer is no. */
async function confirmRemoveSection(section: Section): Promise<void> {
  const beneath = section.childIds.length > 0 ? ' and everything beneath it' : '';
  const confirmed = await askAboutChapter(section.chapterKey, () =>
    confirm({
      title: 'Delete this section?',
      body: `This removes "${section.title}"${beneath} from ${section.chapterKey}.md.`,
      confirmLabel: 'Delete section',
      danger: true,
    })
  );
  if (confirmed) await removeSection(section.ref);
}

export function sectionMenu(section: Section): MenuItem[] {
  const ref = section.ref;
  return [
    { label: 'Add section above', icon: <Plus size={14} />, hint: '⌘ ⇧ Enter', onSelect: () => void addSectionAbove(ref) },
    { label: 'Add section below', icon: <Plus size={14} />, hint: '⌘ Enter', onSelect: () => void addSection(ref, false) },
    { label: 'Add subsection', icon: <CornerDownRight size={14} />, hint: '⌘ →', onSelect: () => void addSection(ref, true) },
    { label: 'Move up', icon: <ArrowUp size={14} />, hint: '⌥ ↑', separated: true, onSelect: () => void reorderSection(ref, 'up') },
    { label: 'Move down', icon: <ArrowDown size={14} />, hint: '⌥ ↓', onSelect: () => void reorderSection(ref, 'down') },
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

/**
 * One section of the document: its heading, its own body, and the two small things allowed beside
 * the heading (status and run count). Everything else about a section lives in the margin.
 */
export const SectionBlock = memo(function SectionBlock({
  section,
  chapter,
  mark,
  dim,
  editing,
  readOnly,
  runCount,
  runActive,
}: SectionBlockProps) {
  const Heading = `h${Math.min(section.level, 6)}` as 'h1';
  const classes = ['sec', mark ? `is-${mark}` : '', dim ? 'is-dim' : ''].filter(Boolean).join(' ');

  return (
    <section
      id={sectionDomId(section.ref)}
      data-ref={section.ref}
      className={classes}
      aria-current={mark === 'selected' ? 'true' : undefined}
      onClick={(event) => {
        // A click that ends a text selection, or lands on a control, is not a request to select the section.
        if (isInteractive(event.target) || window.getSelection()?.toString()) return;
        if (mark !== 'selected') select(section.ref);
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
          <div className="sec-head">
            <Heading className={`sec-title h${Math.min(section.level, 6)}`}>
              <InlineMarkdown text={section.title} chapterKey={chapter.key} />
            </Heading>
            <div className="sec-meta">
              {section.status && (
                <span className="inline-flex items-center gap-1.5" title={`Status: ${section.status}`}>
                  <span className="ui-dot" data-status={section.status} />
                  <span className="status-word">{section.status}</span>
                </span>
              )}
              {runCount > 0 && (
                <button
                  type="button"
                  className="sec-runs"
                  title="Show this section's runs"
                  onClick={() => {
                    select(section.ref);
                    openMargin('runs');
                  }}
                >
                  <span className="ui-dot" data-run={runActive ? 'running' : 'succeeded'} />
                  {plural(runCount, 'run')}
                </button>
              )}
              {!readOnly && (
                <div className="sec-actions">
                  <IconButton
                    label="Run this section"
                    tooltip="Run this section (R)"
                    size="sm"
                    onClick={() => {
                      select(section.ref);
                      openMargin('runs');
                    }}
                  >
                    <Play size={14} />
                  </IconButton>
                  <IconButton label="Edit this section" tooltip="Edit (Enter)" size="sm" onClick={() => startEditing(section.ref)}>
                    <Pencil size={14} />
                  </IconButton>
                  <Menu label="More actions" trigger={<MoreHorizontal size={15} />} items={sectionMenu(section)} />
                </div>
              )}
            </div>
          </div>
          <Markdown text={section.body} chapterKey={chapter.key} />
        </>
      )}
    </section>
  );
});
