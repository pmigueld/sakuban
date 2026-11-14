import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Section } from '../../core';
import { cancelEditing, ensureMarker, saveRawChapter, saveSectionSource, openRawChapter } from '../../store/actions';
import { useApp } from '../../store/store';

/** Grows a textarea to fit its text, so the editor never scrolls inside the page. */
function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [ref, value]);
}

interface LinkQuery {
  /** Offset of the `[[` that opened the link. */
  start: number;
  text: string;
}

/** The link being typed at the caret: an opening `[[` on this line that has not been closed. */
export function linkQueryAt(value: string, caret: number): LinkQuery | null {
  const before = value.slice(0, caret);
  const start = before.lastIndexOf('[[');
  if (start === -1) return null;
  const text = before.slice(start + 2);
  if (/[\]\n|]/.test(text)) return null;
  return { start, text };
}

/** Sections matching what has been typed after `[[`, best matches first. */
export function matchSections(sections: Section[], query: string, limit = 8): Section[] {
  const q = query.trim().toLowerCase();
  if (!q) return sections.slice(0, limit);
  const scored: Array<[score: number, section: Section]> = [];
  for (const section of sections) {
    const title = section.title.toLowerCase();
    const score = title.startsWith(q) ? 0 : title.includes(q) ? 1 : section.id.toLowerCase().includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, section]);
  }
  return scored
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(([, section]) => section);
}

interface SectionEditorProps {
  sectionRef: string;
  chapterKey: string;
  /** The section's source when the editor opened. */
  initial: string;
}

/**
 * Edits one section as raw markdown: its heading line and own body. Cmd/Ctrl+Enter saves, Escape
 * discards, and leaving for another section saves, so a draft is never lost by clicking away.
 */
export function SectionEditor({ sectionRef, chapterKey, initial }: SectionEditorProps) {
  const base = useRef(initial).current;
  const [value, setValue] = useState(initial);
  const [caret, setCaret] = useState(initial.length);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState(0);
  const [linksOff, setLinksOff] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(value);
  const settled = useRef(false);
  const sections = useApp((s) => s.spec.sections);
  latest.current = value;
  useAutoGrow(textarea, value);

  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    // A brand-new section opens with its placeholder title selected, ready to be typed over.
    const placeholder = /^(#{1,6} )New section$/.exec(initial);
    if (placeholder) el.setSelectionRange(placeholder[1].length, initial.length);
    else el.setSelectionRange(initial.length, initial.length);
  }, [initial]);

  // Leaving the editor any other way than Save or Escape keeps the draft by saving it.
  useEffect(
    () => () => {
      if (!settled.current && latest.current !== base) void saveSectionSource(sectionRef, base, latest.current);
    },
    [sectionRef, base]
  );

  const query = linksOff ? null : linkQueryAt(value, caret);
  const matches = useMemo(() => (query ? matchSections(sections, query.text) : []), [sections, query?.text]);
  const choosing = query !== null && matches.length > 0;

  const save = async () => {
    setSaving(true);
    settled.current = true;
    const ok = await saveSectionSource(sectionRef, base, value);
    if (!ok) settled.current = false;
    setSaving(false);
  };

  const cancel = () => {
    settled.current = true;
    cancelEditing();
  };

  const insertLink = (section: Section) => {
    if (!query) return;
    const target = section.chapterKey === chapterKey ? `#${section.id}` : section.ref;
    const link = `[[${target}|${section.title.replace(/[|\]]/g, '')}]]`;
    const next = value.slice(0, query.start) + link + value.slice(caret);
    const position = query.start + link.length;
    setValue(next);
    setCaret(position);
    setPicked(0);
    requestAnimationFrame(() => textarea.current?.setSelectionRange(position, position));
    // The link stores the id, so make sure the id cannot change under it.
    if (!section.hasMarker) void ensureMarker(section.ref);
  };

  return (
    <div className="relative" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      <textarea
        ref={textarea}
        className="editor"
        value={value}
        spellCheck
        aria-label="Section source"
        onChange={(event) => {
          setValue(event.target.value);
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
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            cancel();
          }
        }}
      />
      {choosing && (
        <div className="popover left-0 -mt-1 w-[26rem] max-w-full p-1" role="listbox" aria-label="Link to a section">
          {matches.map((section, index) => (
            <button
              key={section.ref}
              type="button"
              role="option"
              aria-selected={index === picked}
              data-active={index === picked}
              className="menu-item"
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
      <div className="mb-3 flex items-center gap-2 text-[12px] text-ink-3">
        <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={cancel}>
          Discard
        </button>
        <span className="ml-auto hidden sm:inline">
          <span className="kbd">⌘</span> <span className="kbd">Enter</span> save · <span className="kbd">Esc</span> discard ·{' '}
          <span className="kbd">[[</span> link
        </span>
      </div>
    </div>
  );
}

/** Edits a whole chapter as raw text, frontmatter and markers included. */
export function RawChapterEditor({ chapterKey, initial, baseHash }: { chapterKey: string; initial: string; baseHash: string }) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(textarea, value);

  useEffect(() => {
    textarea.current?.focus({ preventScroll: true });
  }, []);

  const save = async () => {
    setSaving(true);
    await saveRawChapter(chapterKey, baseHash, value);
    setSaving(false);
  };

  return (
    <div className="px-14 pb-4">
      <textarea
        ref={textarea}
        className="editor"
        value={value}
        spellCheck={false}
        aria-label="Chapter source"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            openRawChapter(null);
          }
        }}
      />
      <div className="flex items-center gap-2 text-[12px] text-ink-3">
        <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save chapter'}
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => openRawChapter(null)}>
          Discard
        </button>
        <span className="ml-auto">The whole file, exactly as it is on disk.</span>
      </div>
    </div>
  );
}
