import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { SpecWorkspace } from '../../core';
import { select, setSwitcherOpen } from '../../store/actions';
import { useApp } from '../../store/store';

export interface SwitcherHit {
  ref: string;
  title: string;
  /** The file path for a chapter, the chapter title for a section, the matching line for a text hit. */
  context: string;
  /** Chapter the hit is in, shown beside it so sections with the same title can be told apart. */
  chapter: string;
  kind: 'chapter' | 'section' | 'text';
}

/** A line of markdown reduced to its words, for showing as a search snippet. */
export function plainLine(line: string): string {
  return line
    .replace(/<!--.*?-->/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/^[\s>|*+-]+|[\s|]+$/g, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Finds chapters and sections. Titles and ids rank first; a match in a section's text comes after
 * them, with the matching line as its context.
 */
export function searchSpec(spec: SpecWorkspace, query: string, limit = 12): SwitcherHit[] {
  const q = query.trim().toLowerCase();
  const ranked: Array<[rank: number, hit: SwitcherHit]> = [];
  for (const chapter of spec.chapters) {
    const first = chapter.sections[0];
    if (first && (!q || chapter.title.toLowerCase().includes(q) || chapter.key.toLowerCase().includes(q))) {
      ranked.push([
        chapter.title.toLowerCase().startsWith(q) ? 0 : 1,
        { ref: first.ref, title: chapter.title, context: chapter.path, chapter: chapter.title, kind: 'chapter' },
      ]);
    }
    if (!q) continue;
    for (const section of chapter.sections) {
      const title = section.title.toLowerCase();
      if (title.includes(q) || section.id.includes(q)) {
        if (section === first && title === chapter.title.toLowerCase()) continue;
        ranked.push([
          title.startsWith(q) ? 2 : 3,
          { ref: section.ref, title: section.title, context: section.ref, chapter: chapter.title, kind: 'section' },
        ]);
        continue;
      }
      const at = section.body.toLowerCase().indexOf(q);
      if (at !== -1) {
        const lineStart = section.body.lastIndexOf('\n', at) + 1;
        const lineEnd = section.body.indexOf('\n', at);
        const line = plainLine(section.body.slice(lineStart, lineEnd === -1 ? undefined : lineEnd));
        ranked.push([
          4,
          { ref: section.ref, title: section.title, context: line.length > 90 ? `${line.slice(0, 90)}…` : line, chapter: chapter.title, kind: 'text' },
        ]);
      }
    }
  }
  return ranked
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(([, hit]) => hit);
}

/** Cmd/Ctrl+K: jump to any chapter or section by title, id or text. */
export function QuickSwitcher() {
  const open = useApp((s) => s.switcherOpen);
  const spec = useApp((s) => s.spec);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => (open ? searchSpec(spec, query) : []), [open, spec, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setPicked(0);
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [open]);

  if (!open) return null;

  const go = (hit: SwitcherHit | undefined) => {
    if (!hit) return;
    setSwitcherOpen(false);
    select(hit.ref, { scroll: true });
  };

  return (
    <div className="scrim" onMouseDown={() => setSwitcherOpen(false)}>
      <div className="dialog" role="dialog" aria-label="Find a chapter or section" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-rule px-3">
          <Search size={15} className="text-ink-3" />
          <input
            ref={input}
            className="h-11 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-3"
            placeholder="Find a chapter, a section, or some text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSwitcherOpen(false);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (hits.length > 0) setPicked((i) => (i + (event.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                go(hits[picked]);
              }
            }}
          />
        </div>
        <div className="max-h-[50vh] overflow-y-auto p-1.5" role="listbox">
          {hits.length === 0 && <div className="px-3 py-6 text-center text-[13px] text-ink-3">Nothing in the specification matches.</div>}
          {hits.map((hit, index) => (
            <button
              key={`${hit.kind}:${hit.ref}`}
              type="button"
              role="option"
              aria-selected={index === picked}
              data-active={index === picked}
              className="menu-item !py-2"
              onMouseEnter={() => setPicked(index)}
              onClick={() => go(hit)}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{hit.title}</span>
                <span className={`block truncate text-[11.5px] text-ink-3 ${hit.kind === 'text' ? '' : 'font-mono'}`}>{hit.context}</span>
              </span>
              <span className="label shrink-0">{hit.kind === 'chapter' ? 'Chapter' : hit.chapter}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
