import { memo } from 'react';
import { diffWordsWithSpace } from 'diff';

export type DiffLineKind = 'file' | 'hunk' | 'add' | 'del' | 'context' | 'meta';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

/** Classifies the lines of a unified diff. Git's bookkeeping lines are dropped; file names are kept. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      inHunk = false;
      const match = / b\/(.+)$/.exec(raw);
      lines.push({ kind: 'file', text: match ? match[1] : raw.slice(11) });
    } else if (raw.startsWith('@@')) {
      inHunk = true;
      lines.push({ kind: 'hunk', text: raw });
    } else if (!inHunk) {
      if (/^(Binary files|rename (from|to)|deleted file|new file)/.test(raw)) lines.push({ kind: 'meta', text: raw });
    } else if (raw.startsWith('+')) {
      lines.push({ kind: 'add', text: raw });
    } else if (raw.startsWith('-')) {
      lines.push({ kind: 'del', text: raw });
    } else if (raw.startsWith('\\')) {
      lines.push({ kind: 'meta', text: raw });
    } else if (raw.startsWith(' ')) {
      lines.push({ kind: 'context', text: raw });
    }
  }
  return lines;
}

const MAX_LINES = 3000;

/** A unified diff, drawn as text. Nothing in it is ever interpreted as markup. */
export const DiffView = memo(function DiffView({ diff, hideFileNames = false }: { diff: string; hideFileNames?: boolean }) {
  const all = parseUnifiedDiff(diff);
  if (all.length === 0) return <p className="text-[12.5px] text-ink-3">No changes.</p>;
  const lines = all.slice(0, MAX_LINES);
  return (
    <div className="diff">
      {lines.map((line, index) =>
        line.kind === 'file' ? (
          hideFileNames ? null : (
            <div key={index} className="diff-file">
              {line.text}
            </div>
          )
        ) : (
          <span key={index} className="diff-line" data-kind={line.kind}>
            {line.text || ' '}
          </span>
        )
      )}
      {all.length > MAX_LINES && (
        <span className="diff-line" data-kind="meta">
          … {all.length - MAX_LINES} more lines not shown
        </span>
      )}
    </div>
  );
});

/** One run of text in a word-level comparison. */
export interface WordChange {
  kind: 'same' | 'add' | 'del';
  text: string;
}

/** What changed between two versions of a piece of prose, word by word. */
export function wordChanges(before: string, after: string): WordChange[] {
  return diffWordsWithSpace(before, after).map((part) => ({
    kind: part.added ? 'add' : part.removed ? 'del' : 'same',
    text: part.value,
  }));
}

/**
 * Two versions of a section, compared in place. Specification text is prose in long lines, so the
 * comparison is by word and wraps, rather than by line and scrolling sideways.
 */
export function TextDiff({ before, after }: { before: string; after: string }) {
  if (before === after) return <p className="text-[12.5px] text-ink-3">No difference.</p>;
  return (
    <pre className="mono-block wdiff">
      {wordChanges(before, after).map((change, index) =>
        change.kind === 'add' ? (
          <ins key={index}>{change.text}</ins>
        ) : change.kind === 'del' ? (
          <del key={index}>{change.text}</del>
        ) : (
          <span key={index}>{change.text}</span>
        )
      )}
    </pre>
  );
}
