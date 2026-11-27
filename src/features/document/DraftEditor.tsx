import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useSelector } from '@xstate/react';
import { NEW_SECTION_TITLE, type Section } from '../../core';
import { ensureMarker } from '../../store/actions';
import { useApp } from '../../store/store';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip';
import { hasUnsavedText, type EditSessionActor } from '../../store/editSessionMachine';
import { linkQueryAt, matchSections } from './sectionLinks';

function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, value]);
}

export type DraftPlace = 'card' | 'page';
type Field = 'title' | 'body';

interface DraftEditorProps {
  actor: EditSessionActor;
  place: DraftPlace;
  level: number | null;
  chapterKey: string | null;
  closable?: boolean;
  titlePlaceholder?: string;
  bodyPlaceholder?: string;
}

const TITLE_CLASS: Record<DraftPlace, (level: number | null) => string> = {
  card: () => 'gcard-title draft-title',
  page: (level) => `sec-title h${Math.min(level ?? 1, 6)} draft-title`,
};

const BODY_CLASS: Record<DraftPlace, string> = {
  card: 'prose prose-card draft-body',
  page: 'prose draft-body',
};

export function DraftEditor({
  actor,
  place,
  level,
  chapterKey,
  closable = true,
  titlePlaceholder = 'Section title',
  bodyPlaceholder = 'What this part should do…',
}: DraftEditorProps) {
  const title = useSelector(actor, (snapshot) => snapshot.context.title);
  const body = useSelector(actor, (snapshot) => snapshot.context.body);
  const refusal = useSelector(actor, (snapshot) => snapshot.context.refusal);
  const unsaved = useSelector(actor, hasUnsavedText);
  const saving = useSelector(actor, (snapshot) => snapshot.matches('saving'));
  const confirming = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'confirmingDiscard' }));
  const untitled = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'untitled' }));
  const refused = useSelector(actor, (snapshot) => snapshot.matches({ editing: 'refused' }));
  const root = useRef<HTMLDivElement>(null);
  const titleField = useRef<HTMLTextAreaElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const lastField = useRef<Field>('body');
  const [caret, setCaret] = useState(body.length);
  const [picked, setPicked] = useState(0);
  const [linksOff, setLinksOff] = useState(false);
  const sections = useApp((s) => s.spec.sections);
  useAutoGrow(titleField, title);
  useAutoGrow(bodyField, body);

  const fieldOf = (field: Field) => (field === 'title' ? titleField.current : bodyField.current);

  const focusField = (field: Field, position?: number) => {
    const el = fieldOf(field);
    if (!el) return;
    const at = position ?? el.value.length;
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at);
  };

  useEffect(() => {
    const opened = actor.getSnapshot().context.title;
    if (opened === '' || opened === NEW_SECTION_TITLE) {
      titleField.current?.focus({ preventScroll: true });
      titleField.current?.select();
    } else {
      focusField('body');
    }
  }, [actor]);

  useEffect(() => {
    if (untitled) focusField('title');
  }, [untitled]);

  useEffect(() => {
    if (!root.current?.contains(document.activeElement)) focusField(lastField.current);
  }, [confirming]);

  const query = chapterKey === null || linksOff || saving ? null : linkQueryAt(body, caret);
  const matches = useMemo(() => (query ? matchSections(sections, query.text) : []), [sections, query?.text]);
  const choosing = query !== null && matches.length > 0;

  const insertLink = (section: Section) => {
    if (!query) return;
    const target = section.chapterKey === chapterKey ? `#${section.id}` : section.ref;
    const link = `[[${target}|${section.title.replace(/[|\]]/g, '')}]]`;
    const next = body.slice(0, query.start) + link + body.slice(caret);
    const position = query.start + link.length;
    actor.send({ type: 'BODY', value: next });
    setCaret(position);
    setPicked(0);
    requestAnimationFrame(() => bodyField.current?.setSelectionRange(position, position));
    if (!section.hasMarker) void ensureMarker(section.ref);
  };

  const saveOrLeave = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      actor.send({ type: 'SAVE' });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (closable || unsaved) actor.send({ type: 'ESCAPE' });
    }
  };

  return (
    <div
      ref={root}
      className="draft"
      data-place={place}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={saveOrLeave}
    >
      <div className="draft-head">
        <textarea
          ref={titleField}
          className={TITLE_CLASS[place](level)}
          rows={1}
          value={title}
          readOnly={saving}
          spellCheck
          placeholder={titlePlaceholder}
          aria-label="Title"
          aria-invalid={untitled || undefined}
          onFocus={() => {
            lastField.current = 'title';
          }}
          onChange={(event) => actor.send({ type: 'TITLE', value: event.target.value.replace(/\r?\n/g, ' ') })}
          onKeyDown={(event) => {
            const mod = event.metaKey || event.ctrlKey;
            const atEnd = event.currentTarget.selectionStart === title.length && event.currentTarget.selectionEnd === title.length;
            if ((event.key === 'Enter' && !mod) || (event.key === 'ArrowDown' && atEnd)) {
              event.preventDefault();
              focusField('body', 0);
            }
          }}
        />
        {level !== null && (
          <Tooltip content={`Heading level ${level}. It follows the section's place in the tree.`} side="bottom">
            <span className="draft-level">H{level}</span>
          </Tooltip>
        )}
      </div>
      <div className="draft-text">
        <textarea
          ref={bodyField}
          className={BODY_CLASS[place]}
          rows={2}
          value={body}
          readOnly={saving}
          spellCheck
          placeholder={bodyPlaceholder}
          aria-label="Text"
          onFocus={() => {
            lastField.current = 'body';
          }}
          onChange={(event) => {
            actor.send({ type: 'BODY', value: event.target.value });
            setCaret(event.target.selectionStart);
            setLinksOff(false);
            setPicked(0);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (choosing) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setPicked((i) => (i + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                insertLink(matches[picked] ?? matches[0]);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setLinksOff(true);
                return;
              }
            }
            const atStart = event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0;
            if (atStart && (event.key === 'ArrowUp' || (event.key === 'Backspace' && body === ''))) {
              event.preventDefault();
              focusField('title');
            }
          }}
        />
        {choosing && (
          <div className="doc-links on-page" role="listbox" aria-label="Link to a section">
            {matches.map((section, index) => (
              <button
                key={section.ref}
                type="button"
                role="option"
                aria-selected={index === picked}
                data-active={index === picked}
                className="doc-link-option"
                onMouseDown={(event) => {
                  event.preventDefault();
                  insertLink(section);
                }}
              >
                <span className="flex-1 truncate">{section.title}</span>
                <span className="num truncate text-[11px] text-ink-3">{section.ref}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {confirming ? (
        <div key="ask" className="draft-bar" role="alert">
          <span className="draft-ask">
            <strong>Discard what you wrote?</strong> <span className="ui-kbd">Esc</span> again discards it.
          </span>
          <Button variant="danger" size="sm" onClick={() => actor.send({ type: 'DISCARD' })}>
            Discard
          </Button>
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              actor.send({ type: 'KEEP' });
              focusField(lastField.current);
            }}
          >
            Keep writing
          </Button>
        </div>
      ) : (
        <div key="bar" className="draft-bar">
          <Button variant="primary" size="sm" disabled={saving} onClick={() => actor.send({ type: 'SAVE' })}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
          {(closable || unsaved) && (
            <Button variant="quiet" size="sm" disabled={saving} onClick={() => actor.send({ type: 'DISCARD' })}>
              Discard
            </Button>
          )}
          {untitled && (
            <span className="draft-note" role="alert">
              Give it a title first.
            </span>
          )}
          {refused && (
            <span className="draft-note" role="alert">
              Not saved. Your text is still here.{refusal ? ` ${refusal}` : ''}
            </span>
          )}
          <span className="draft-keys">
            <span className="ui-kbd">⌘</span> <span className="ui-kbd">Enter</span> save
            {(closable || unsaved) && (
              <>
                {' '}
                · <span className="ui-kbd">Esc</span> discard
              </>
            )}
            {chapterKey !== null && (
              <>
                {' '}
                · <span className="ui-kbd">[[</span> link
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
