import { useEffect, useMemo, useState } from 'react';
import { Chapter, Section, SpecWorkspace } from '../../core';
import { select, setSwitcherOpen } from '../../store/actions';
import { useApp } from '../../store/store';
import { CommandPalette } from '../../ui/CommandPalette';

interface SwitcherHit {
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

interface SearchTexts {
  title: string;
  key: string;
  sections: Array<{ section: Section; title: string; body: string }>;
}

const textsByChapter = new WeakMap<Chapter, SearchTexts>();

function searchTexts(chapter: Chapter): SearchTexts {
  const known = textsByChapter.get(chapter);
  if (known) return known;
  const texts: SearchTexts = {
    title: chapter.title.toLowerCase(),
    key: chapter.key.toLowerCase(),
    sections: chapter.sections.map((section) => ({ section, title: section.title.toLowerCase(), body: section.body.toLowerCase() })),
  };
  textsByChapter.set(chapter, texts);
  return texts;
}

interface Candidate {
  rank: number;
  chapter: Chapter;
  section: Section | null;
  at: number;
}

const RANKS = 6;

export function searchSpec(spec: SpecWorkspace, query: string, limit = 12): SwitcherHit[] {
  const q = query.trim().toLowerCase();
  const buckets: Candidate[][] = Array.from({ length: RANKS }, () => []);
  const keep = Math.max(limit, 1);
  let full = 0;
  const offer = (candidate: Candidate): void => {
    const bucket = buckets[candidate.rank];
    if (bucket.length >= keep) return;
    bucket.push(candidate);
    if (bucket.length === keep) full++;
  };

  for (const chapter of spec.chapters) {
    const texts = searchTexts(chapter);
    const first = chapter.sections[0];
    const chapterHit = first !== undefined && (!q || texts.title.includes(q) || texts.key.includes(q));
    if (chapterHit) offer({ rank: texts.title === q ? 0 : texts.title.startsWith(q) ? 1 : 3, chapter, section: null, at: -1 });
    if (!q) continue;
    if (full === RANKS) break;
    for (const { section, title, body } of texts.sections) {
      if (title.includes(q) || section.id.includes(q)) {
        if (chapterHit && section === first && title === texts.title) continue;
        offer({ rank: title === q ? 0 : title.startsWith(q) ? 2 : 4, chapter, section, at: -1 });
        if (full === RANKS) break;
        continue;
      }
      const at = body.indexOf(q);
      if (at !== -1) {
        offer({ rank: 5, chapter, section, at });
        if (full === RANKS) break;
      }
    }
  }

  return buckets
    .flat()
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((candidate) => hitOf(candidate));
}

function hitOf(candidate: Candidate): SwitcherHit {
  const { chapter, section, at } = candidate;
  if (section === null) {
    return { ref: chapter.sections[0].ref, title: chapter.title, context: chapter.path, chapter: chapter.title, kind: 'chapter' };
  }
  if (at === -1) {
    return { ref: section.ref, title: section.title, context: section.ref, chapter: chapter.title, kind: 'section' };
  }
  const lineStart = section.body.lastIndexOf('\n', at) + 1;
  const lineEnd = section.body.indexOf('\n', at);
  const line = plainLine(section.body.slice(lineStart, lineEnd === -1 ? undefined : lineEnd));
  return { ref: section.ref, title: section.title, context: line.length > 90 ? `${line.slice(0, 90)}…` : line, chapter: chapter.title, kind: 'text' };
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
