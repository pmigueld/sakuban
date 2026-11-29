import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { act, memo, type PointerEvent as ReactPointerEvent } from 'react';
import { GripVertical, MoreHorizontal, Pencil, Play, Plus } from 'lucide-react';
import { afterEach, describe, expect, it } from 'bun:test';
import { cleanup, render } from '@testing-library/react';
import { Chapter, Section, hashText, type SpecFileData } from '../../core';
import { ColumnsView } from '../../features/columns/ColumnsView';
import { isInteractive, sectionMenu } from '../../features/document/SectionBlock';
import { InlineMarkdown, Markdown } from '../../features/document/Markdown';
import { shortcutKey } from '../../features/shell/shortcuts';
import { CardLight, cardLights } from '../../lib/columns';
import type { DropMark } from '../../features/columns/useCanvasGestures';
import { groupRunsByRef, isActive } from '../../lib/runs';
import { select } from '../../store/actions';
import type { EditSessionActor } from '../../store/editSessionMachine';
import { getState, resetState, setFiles, setState } from '../../store/store';
import { Button, IconButton } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { Tooltip } from '../../ui/Tooltip';


function cardDomId(ref: string): string {
  return `card:${ref}`;
}

interface ReferenceCardProps {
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

const ReferenceCard = memo(function ReferenceCard({ section, chapter, light, editor, readOnly, runCount, runActive, dragging, drop, dropParent, onHeadPointerDown }: ReferenceCardProps) {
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
      }}
    >
      {editor ? (
        <span />
      ) : (
        <>
          <header className="gcard-head" data-drag-handle={readOnly ? undefined : true} onPointerDown={readOnly ? undefined : (event) => onHeadPointerDown(section.ref, event)}>
            {!readOnly && <GripVertical size={13} className="gcard-grip" aria-hidden="true" />}
            <h3 className="gcard-title">
              <InlineMarkdown text={section.title} chapterKey={chapter.key} />
            </h3>
            <span className="gcard-meta">
              {section.status && <span className="ui-dot" data-status={section.status} title={`Status: ${section.status}`} />}
              {runCount > 0 && (
                <button type="button" className="gcard-runs" title={`${runCount} run${runCount === 1 ? '' : 's'}. Show them`}>
                  {runActive && <span className="ui-dot" data-run="running" />}
                  {runCount}
                </button>
              )}
              {selected && !readOnly && (
                <span className="gcard-actions">
                  <IconButton size="sm" label="Run this section" tooltip="Run this section (R)" aria-keyshortcuts={shortcutKey('run')}>
                    <Play size={13} />
                  </IconButton>
                  <IconButton size="sm" label="Edit this section" tooltip="Edit (Enter)" aria-keyshortcuts={shortcutKey('edit')}>
                    <Pencil size={13} />
                  </IconButton>
                  <Menu label="More actions" trigger={<MoreHorizontal size={14} />} items={sectionMenu(section)} triggerKeyShortcuts={shortcutKey('more')} />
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
                <Button variant="primary" className="gcard-add is-above" aria-label="Add a section above">
                  <Plus size={12} />
                </Button>
              </Tooltip>
              <Tooltip content="Add a section below (Cmd/Ctrl + Enter)" side="bottom">
                <Button variant="primary" className="gcard-add is-below" aria-label="Add a section below">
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

function referenceLight(selected: Section | null, sent: Set<string> | null, lights: Map<string, CardLight>, ref: string): CardLight {
  return !selected
    ? 'lineage'
    : sent && ref !== selected.ref
      ? sent.has(ref)
        ? 'within'
        : 'far'
      : (lights.get(ref) ?? 'far');
}

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const arbFiles = (): fc.Arbitrary<SpecFileData[]> =>
  fc
    .record({
      chapters: fc.integer({ min: 1, max: 3 }),
      sections: fc.integer({ min: 1, max: 5 }),
      statuses: fc.array(fc.constantFrom('none', 'draft', 'ready', 'done'), { minLength: 1, maxLength: 4 }),
      bodies: fc.array(fc.constantFrom('plain', 'link', 'code'), { minLength: 1, maxLength: 4 }),
    })
    .map((raw) => {
      return Array.from({ length: raw.chapters }, (_, chapter) => {
        const parts = [`# Chapter ${chapter}`, '', 'Opening words.'];
        for (let section = 0; section < raw.sections; section++) {
          const status = raw.statuses[section % raw.statuses.length];
          const marker = `<!-- section:id="c${chapter}-s${section}"${status === 'none' ? '' : ` status="${status}"`} -->`;
          const body =
            raw.bodies[section % raw.bodies.length] === 'link'
              ? `See [[#c${chapter}-s0]].`
              : raw.bodies[section % raw.bodies.length] === 'code'
                ? '```ts\nconst x = 1;\n```'
                : `Words in section ${section}.`;
          parts.push('', `${'#'.repeat((section % 3) + 1 === 1 ? 2 : (section % 3) + 1)} ${chapter}-${section} ${marker}`, '', body);
        }
        const content = `${parts.join('\n')}\n`;
        return file(`${String(chapter).padStart(2, '0')}-card.md`, content);
      });
    });

function normalized(html: string): string {
  return html
    .replace(/ui-sdk-_r_[A-Za-z0-9]+_-/g, 'ui-sdk-generated-')
    .replace(/\s+/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
}

function referenceCardHtml(spec: ReturnType<typeof getState>['spec'], ref: string, selectedRef: string | null, runs: ReturnType<typeof getState>['runs']): string {
  const section = spec.sectionByRef.get(ref);
  if (!section) throw new Error(`no section ${ref}`);
  const chapter = spec.chapterByKey.get(section.chapterKey);
  if (!chapter) throw new Error(`no chapter ${section.chapterKey}`);
  const runsByRef = groupRunsByRef(runs);
  const sectionRuns = runsByRef.get(section.ref);
  const lights = cardLights(spec, selectedRef);
  const selected = selectedRef ? (spec.sectionByRef.get(selectedRef) ?? null) : null;
  const light = referenceLight(selected, null, lights, section.ref);
  const host = document.createElement('div');
  const view = render(
    <ReferenceCard
      section={section}
      chapter={chapter}
      light={light}
      editor={null}
      readOnly={false}
      runCount={sectionRuns?.length ?? 0}
      runActive={sectionRuns?.some(isActive) ?? false}
      dragging={false}
      drop={null}
      dropParent={false}
      onHeadPointerDown={() => {}}
    />,
    { container: host }
  );
  const html = normalized(view.container.innerHTML);
  view.unmount();
  return html;
}

function runsFor(count: number, refs: string[]): ReturnType<typeof getState>['runs'] {
  return Array.from({ length: count }, (_, index) => ({
    id: `run-${index}`,
    sectionRef: refs[index % refs.length],
    sectionTitle: `section ${index}`,
    scope: 'slice' as const,
    coveredRefs: [],
    agentId: 'agent',
    agentLabel: 'Agent',
    agentVersion: null,
    model: 'model',
    resolvedModel: null,
    effort: null,
    command: [],
    sessionId: null,
    parentRunId: null,
    revision: `revision-${index}`,
    contextChars: 10,
    contextTokensEstimate: 3,
    contextParts: [],
    status: index % 2 === 0 ? ('running' as const) : ('succeeded' as const),
    endReason: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    startedAt: null,
    finishedAt: null,
    startCommit: null,
    startBranch: null,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    worktreeRemoved: false,
    usage: {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      costUsd: null,
      turns: null,
      byModel: {},
      complete: true,
      costIsEstimate: false,
    },
    outcome: null,
    verdict: null,
    error: null,
    exitCode: null,
  }));
}

afterEach(cleanup);

describe('a card keeps the same markup whatever its section object went through (perf item 2)', () => {
  it('renders every card the same as the reference card through generated selections and run counts', () => {
    fc.assert(
      fc.property(arbFiles(), fc.array(fc.integer({ min: 0, max: 24 }), { minLength: 1, maxLength: 3 }), fc.integer({ min: 0, max: 3 }), (files, moves, runSeed) => {
        resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false });
        setFiles(files);
        const spec = getState().spec;
        const refs = spec.sections.map((section) => section.ref);
        const runs = runSeed === 0 ? [] : runsFor(runSeed * 2, refs.slice(0, 2));
        setState({ runs });
        const view = render(<ColumnsView readOnly={false} />);
        for (const move of moves) {
          act(() => select(refs[move % refs.length]));
          for (const card of view.container.querySelectorAll<HTMLElement>('.ggroup > .gcard')) {
            const ref = card.dataset.ref ?? '';
            if (!ref) continue;
            expect(normalized(card.outerHTML)).toBe(referenceCardHtml(getState().spec, ref, getState().selectedRef, getState().runs));
          }
        }
        view.unmount();
      }),
      { numRuns: 4 }
    );
  }, 30_000);

  it('keeps the card node and markup through an edit that replaces its section object but not its text', () => {
    resetState({ phase: 'ready', view: 'document', layout: 'columns', contentsOpen: false, marginOpen: false });
    setFiles([file('01-card.md', ['# One', '', '## A', '', 'A words.', '', '## B', '', 'B words.'].join('\n'))]);
    const view = render(<ColumnsView readOnly={false} />);
    act(() => select('01-card#a'));
    const before = view.container.querySelector<HTMLElement>('.gcard[data-ref="01-card#b"]');
    const edited = [
      file(
        '01-card.md',
        ['# One', '', '## A', '', 'A words, revised.', '', '## B', '', 'B words.'].join('\n')
      ),
    ];
    act(() => setFiles(edited));
    const after = view.container.querySelector<HTMLElement>('.gcard[data-ref="01-card#b"]');
    expect(after).toBe(before);
    expect(normalized(after!.outerHTML)).toBe(referenceCardHtml(getState().spec, '01-card#b', getState().selectedRef, getState().runs));
    view.unmount();
  });
});
