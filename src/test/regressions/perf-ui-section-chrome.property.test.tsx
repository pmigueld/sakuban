import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { act } from 'react';
import { getDescendants, getLineage } from '../../core';
import { MoreHorizontal, Pencil, Play } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Chapter, RunStatus, Section, hashText, type SpecFileData } from '../../core';
import { DocumentView } from '../../features/document/DocumentView';
import { DraftEditor } from '../../features/document/DraftEditor';
import { InlineMarkdown, Markdown } from '../../features/document/Markdown';
import { isInteractive, sectionDomId, sectionMenu } from '../../features/document/SectionBlock';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { openMargin, select, startEditing } from '../../store/actions';
import { getState, resetState, setFiles, setState } from '../../store/store';
import { RUN_STATUS_LABEL } from '../../lib/runs';
import { plural } from '../../lib/format';
import { IconButton } from '../../ui/Button';
import { Menu } from '../../ui/Menu';

type SectionMark = 'selected' | 'lineage' | 'within' | null;

function ReferenceSectionBlock({
  section,
  chapter,
  mark,
  dim,
  editor,
  readOnly,
  runCount,
  runStatus,
}: {
  section: Section;
  chapter: Chapter;
  mark: SectionMark;
  dim: boolean;
  editor: EditSessionActor | null;
  readOnly: boolean;
  runCount: number;
  runStatus: RunStatus | null;
}) {
  const editing = editor !== null;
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
      aria-current={mark === 'selected' ? 'true' : undefined}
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
}

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const arbFiles = (): fc.Arbitrary<SpecFileData[]> =>
  fc
    .record({
      chapters: fc.integer({ min: 1, max: 2 }),
      sections: fc.integer({ min: 1, max: 3 }),
      statuses: fc.array(fc.constantFrom('none', 'draft', 'ready', 'done'), { minLength: 1, maxLength: 4 }),
    })
    .map((raw) =>
      Array.from({ length: raw.chapters }, (_, chapter) => {
        const parts = [`# Chapter ${chapter}`, '', 'Opening words.'];
        for (let section = 0; section < raw.sections; section++) {
          const status = raw.statuses[section % raw.statuses.length];
          const marker = `<!-- section:id="c${chapter}-s${section}"${status === 'none' ? '' : ` status="${status}"`} -->`;
          parts.push('', `## ${chapter}-${section} ${marker}`, '', `Words in section ${section}, with [[#c${chapter}-s0]].`);
        }
        const content = `${parts.join('\n')}\n`;
        return file(`${String(chapter).padStart(2, '0')}-chrome.md`, content);
      })
    );

function normalized(html: string): string {
  return html
    .replace(/ui-sdk-[A-Za-z0-9_-]+/g, 'ui-sdk-generated')
    .replace(/\s+/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
}

function sectionElement(container: HTMLElement, ref: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
  if (!element) throw new Error(`no section ${ref}`);
  return element;
}

function expectedMark(ref: string): SectionMark {
  const spec = getState().spec;
  const selectedRef = getState().selectedRef;
  const selected = selectedRef ? (spec.sectionByRef.get(selectedRef) ?? null) : null;
  if (!selected) return null;
  if (selected.ref === ref) return 'selected';
  if (getDescendants(spec, selected).some((section) => section.ref === ref)) return 'within';
  if (getLineage(spec, selected).some((step) => step.kind === 'section' && step.section.ref === ref)) return 'lineage';
  return null;
}

function referenceHtml(ref: string, mark: SectionMark): string {
  const spec = getState().spec;
  const section = spec.sectionByRef.get(ref);
  if (!section) throw new Error(`no section ${ref}`);
  const chapter = spec.chapterByKey.get(section.chapterKey);
  if (!chapter) throw new Error(`no chapter ${section.chapterKey}`);
  const host = document.createElement('div');
  const view = render(<ReferenceSectionBlock section={section} chapter={chapter} mark={mark} dim={false} editor={null} readOnly={false} runCount={0} runStatus={null} />, { container: host });
  const html = normalized(view.container.innerHTML);
  view.unmount();
  return html;
}

afterEach(cleanup);

describe('a section keeps its markup and its three buttons in every state (perf item 5)', () => {
  it('shows exactly the reference markup whether a section is selected, hovered or neither', () => {
    fc.assert(
      fc.property(arbFiles(), (files) => {
        resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
        setFiles(files);
        const refs = getState().spec.sections.map((section) => section.ref);
        const view = render(<DocumentView readOnly={false} />);
        for (const ref of refs) expect(normalized(sectionElement(view.container, ref).outerHTML)).toBe(referenceHtml(ref, expectedMark(ref)));
        for (const ref of refs) {
          act(() => select(ref));
          expect(normalized(sectionElement(view.container, ref).outerHTML)).toBe(referenceHtml(ref, expectedMark(ref)));
        }
        for (const ref of refs) {
          const element = sectionElement(view.container, ref);
          act(() => {
            fireEvent.pointerEnter(element);
          });
          expect(normalized(element.outerHTML)).toBe(referenceHtml(ref, expectedMark(ref)));
          act(() => {
            fireEvent.pointerLeave(element);
          });
        }
        view.unmount();
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('keeps every section byte for byte through an edit, selected or not', () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    const initial = [file('01-chrome.md', ['# One', '', '## A', '', 'A words.', '', '## B', '', 'B words.'].join('\n'))];
    setFiles(initial);
    act(() => select('01-chrome#a'));
    const view = render(<DocumentView readOnly={false} />);
    const edited = [{ ...initial[0], content: `${initial[0].content}\n\nA new line with [[#a|a link]].`, hash: hashText(`${initial[0].content}\n\nA new line with [[#a|a link]].`), mtimeMs: 1 }];
    act(() => setFiles(edited));
    expect(normalized(sectionElement(view.container, '01-chrome#a').outerHTML)).toBe(referenceHtml('01-chrome#a', 'selected'));
    expect(normalized(sectionElement(view.container, '01-chrome#b').outerHTML)).toBe(referenceHtml('01-chrome#b', null));
    view.unmount();
  });

  it('lets the keyboard reach every section’s controls by name, selected or not', () => {
    resetState({ phase: 'ready', view: 'document', layout: 'page', contentsOpen: false, marginOpen: false });
    setFiles([file('01-keys.md', ['# One', '', '## A', '', 'A words.', '', '## B', '', 'B words.'].join('\n'))]);
    act(() => select('01-keys#b'));
    const view = render(<DocumentView readOnly={false} />);
    const section = view.container.querySelector<HTMLElement>('[data-ref="01-keys#b"]');
    if (!section) throw new Error('no section');
    const edit = section.querySelector<HTMLButtonElement>('button[aria-label="Edit this section"]');
    expect(edit).not.toBeNull();
    edit?.focus();
    expect(document.activeElement).toBe(edit);
    expect(edit?.getAttribute('aria-label')).toBe('Edit this section');
    expect(section.querySelector('button[aria-label="Run this section"]')).not.toBeNull();
    expect(section.querySelector('button[aria-label="More actions"]')).not.toBeNull();

    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    act(() => select(null));
    for (const ref of ['01-keys#one', '01-keys#a', '01-keys#b']) {
      const quiet = view.container.querySelector<HTMLElement>(`[data-ref="${ref}"]`);
      const buttons = [...(quiet?.querySelectorAll<HTMLButtonElement>('.sec-actions button') ?? [])];
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Run this section', 'Edit this section', 'More actions']);
      for (const button of buttons) {
        button.focus();
        expect(document.activeElement).toBe(button);
      }
    }
    expect(screen.getAllByRole('button', { name: 'Edit this section' })).toHaveLength(3);
    view.unmount();
  }, 30_000);
});
