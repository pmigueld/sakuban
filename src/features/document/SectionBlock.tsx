import { memo } from 'react';
import { ArrowDown, ArrowUp, CornerDownRight, IndentDecrease, IndentIncrease, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Chapter, SECTION_STATUSES, Section, sectionSource } from '../../core';
import {
  addSection,
  addSectionAbove,
  openMargin,
  removeSection,
  reorderSection,
  select,
  setStatus,
  shiftLevel,
  startEditing,
} from '../../store/actions';
import { plural } from '../../lib/format';
import { Menu, type MenuItem } from '../shell/Menu';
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

export function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('a, button, input, textarea, select, [role="menu"]') !== null;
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
        icon: <span className="dot" data-status={status} />,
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
      onSelect: () => {
        const beneath = section.childIds.length > 0 ? ' and everything beneath it' : '';
        if (window.confirm(`Delete "${section.title}"${beneath}? This removes the text from ${section.chapterKey}.md.`)) {
          void removeSection(ref);
        }
      },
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
                  <span className="dot" data-status={section.status} />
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
                  <span className="dot" data-run={runActive ? 'running' : 'succeeded'} />
                  {plural(runCount, 'run')}
                </button>
              )}
              {!readOnly && (
                <div className="sec-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="Run this section (R)"
                    aria-label="Run this section"
                    onClick={() => {
                      select(section.ref);
                      openMargin('runs');
                    }}
                  >
                    <Play size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Edit (Enter)"
                    aria-label="Edit this section"
                    onClick={() => startEditing(section.ref)}
                  >
                    <Pencil size={14} />
                  </button>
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
