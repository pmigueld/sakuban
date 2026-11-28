import { useEffect, useMemo, useState } from 'react';
import { SpecWorkspace } from '../../core';
import { select, setSwitcherOpen } from '../../store/actions';
import { useApp } from '../../store/store';
import { CommandPalette } from '../../ui/CommandPalette';

export interface SwitcherHit {
  ref: string;
  title: string;
  context: string;
  chapter: string;
  kind: 'chapter' | 'section' | 'text';
}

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

export function searchSpec(spec: SpecWorkspace, query: string, limit = 12): SwitcherHit[] {
  const q = query.trim().toLowerCase();
  const ranked: Array<[rank: number, hit: SwitcherHit]> = [];
  for (const chapter of spec.chapters) {
    const first = chapter.sections[0];
    const chapterTitle = chapter.title.toLowerCase();
    const chapterHit = first !== undefined && (!q || chapterTitle.includes(q) || chapter.key.toLowerCase().includes(q));
    if (chapterHit) {
      ranked.push([
        chapterTitle === q ? 0 : chapterTitle.startsWith(q) ? 1 : 3,
        { ref: first.ref, title: chapter.title, context: chapter.path, chapter: chapter.title, kind: 'chapter' },
      ]);
    }
    if (!q) continue;
    for (const section of chapter.sections) {
      const title = section.title.toLowerCase();
      if (title.includes(q) || section.id.includes(q)) {
        if (chapterHit && section === first && title === chapterTitle) continue;
        ranked.push([
          title === q ? 0 : title.startsWith(q) ? 2 : 4,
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
          5,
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

export function QuickSwitcher() {
  const open = useApp((s) => s.switcherOpen);
  const spec = useApp((s) => s.spec);
  const [query, setQuery] = useState('');
  const hits = useMemo(() => (open ? searchSpec(spec, query) : []), [open, spec, query]);

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={setSwitcherOpen}
      label="Find a chapter or section"
      placeholder="Find a chapter, a section, or some text"
      query={query}
      onQueryChange={setQuery}
      items={hits}
      itemKey={(hit) => `${hit.kind}:${hit.ref}`}
      renderItem={(hit) => (
        <>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{hit.title}</span>
            <span className={`block truncate text-[11.5px] text-ink-3 ${hit.kind === 'text' ? '' : 'font-mono'}`}>{hit.context}</span>
          </span>
          <span className="ui-label shrink-0">{hit.kind === 'chapter' ? 'Chapter' : hit.chapter}</span>
        </>
      )}
      onSelect={(hit) => {
        setSwitcherOpen(false);
        select(hit.ref, { scroll: true });
      }}
      empty="Nothing in the specification matches."
    />
  );
}
