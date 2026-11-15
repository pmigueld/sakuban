import { useMemo, useState } from 'react';
import { Check, Copy, GitCommitHorizontal } from 'lucide-react';
import { ContextRole, Section, compileContext, resolveLink, sectionSource, shortRevision } from '../../core';
import { api } from '../../api/client';
import { checkpoint, select, setScope, toggleContextHighlight } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatAgo, formatTokens, plural } from '../../lib/format';
import { useResource } from '../../lib/useResource';
import { Button, IconButton } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { Segmented } from '../../ui/Segmented';
import { Switch } from '../../ui/Switch';
import { TextDiff } from '../runs/DiffView';

// ───────────────────────────── Context ─────────────────────────────

const ROLE_HEADINGS: Array<[ContextRole[], string, string]> = [
  [['pinned'], 'Pinned', 'Sent with every run.'],
  [['preamble', 'lineage'], 'Lineage', 'Everything above this section, from the top down.'],
  [['reference'], 'References', 'What this section links to.'],
  [['target'], 'Target', 'What the model is asked to build.'],
];

/** Copies a text, and shows a tick for a moment once it has been copied. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={label}
      tooltip={copied ? 'Copied' : label}
      size="sm"
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check size={13} className="text-ok" /> : <Copy size={13} />}
    </IconButton>
  );
}

/** The compiled context for the selected section, exactly as a model would receive it. */
export function ContextTab({ section }: { section: Section }) {
  const spec = useApp((s) => s.spec);
  const scope = useApp((s) => s.scope);
  const highlight = useApp((s) => s.contextHighlight);
  const specDir = useApp((s) => s.info?.specDir);
  const context = useMemo(() => compileContext(spec, section.ref, scope, { specDir }), [spec, section.ref, scope, specDir]);
  if (!context) return null;

  return (
    <div className="space-y-4 p-3">
      <div className="flex items-center justify-between gap-2">
        <Segmented
          label="Scope"
          value={scope}
          onValueChange={setScope}
          options={[
            { value: 'slice', label: 'Slice' },
            { value: 'chain', label: 'Chain' },
          ]}
        />
        <Switch checked={highlight} onCheckedChange={() => toggleContextHighlight()}>
          Show in document
        </Switch>
      </div>

      <div className="ui-card p-3 text-[12.5px]">
        <div className="flex items-baseline justify-between">
          <span className="text-ink-2">
            ≈<span className="num text-ink">{formatTokens(context.tokensEstimate)}</span> tokens
            <span className="text-ink-3"> · {context.chars.toLocaleString('en-US')} characters</span>
          </span>
          <span className="num text-[11px] text-ink-3" title="Revision: names the specification text in this context">
            {shortRevision(context.revision)}
          </span>
        </div>
        {ROLE_HEADINGS.map(([roles, heading, hint]) => {
          const parts = context.parts.filter((p) => roles.includes(p.role));
          if (parts.length === 0) return null;
          return (
            <div key={heading} className="mt-3">
              <div className="ui-label" title={hint}>
                {heading}
              </div>
              {parts.map((part) => {
                const target = spec.sectionByRef.get(part.ref) ?? spec.chapterByKey.get(part.ref)?.sections[0];
                return (
                  <button
                    key={`${part.role}:${part.ref}`}
                    type="button"
                    className="margin-row !px-0 !py-1"
                    disabled={!target}
                    title={part.ref}
                    onClick={() => target && select(target.ref, { scroll: true })}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {part.title}
                      {part.role === 'preamble' && <span className="text-ink-3"> (chapter opening)</span>}
                    </span>
                    <span className="num text-[11px] text-ink-3">{part.chars.toLocaleString('en-US')}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="ui-label">Full text</span>
          <CopyButton text={context.text} label="Copy the context" />
        </div>
        <pre className="ui-mono max-h-[60vh] overflow-y-auto">{context.text}</pre>
      </div>
    </div>
  );
}

// ───────────────────────────── History ─────────────────────────────

function Checkpoint({ dirty }: { dirty: string[] }) {
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="ui-card p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true);
        if (await checkpoint(message.trim() || 'Update specification')) setMessage('');
        setSaving(false);
      }}
    >
      <p className="text-[12.5px] leading-snug text-ink-2">
        {plural(dirty.length, 'chapter')} changed since the last commit:{' '}
        <span className="num text-[11.5px] text-ink-3">{dirty.slice(0, 4).join(', ')}{dirty.length > 4 ? ` and ${dirty.length - 4} more` : ''}</span>
      </p>
      <div className="mt-2 flex gap-1.5">
        <Input
          size="sm"
          placeholder="What changed in the specification"
          aria-label="Checkpoint message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
        <Button variant="primary" size="sm" type="submit" className="shrink-0" disabled={saving} title="Commit the specification folder, and only that folder">
          <GitCommitHorizontal size={13} /> {saving ? 'Saving…' : 'Checkpoint'}
        </Button>
      </div>
    </form>
  );
}

/** Every commit that touched the chapter, whichever section it changed. */
function ChapterCommits({ path, head }: { path: string; head: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button variant="quiet" size="sm" className="-ml-1.5" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} every commit to {path}
      </Button>
      {open && <ChapterCommitList path={path} head={head} />}
    </div>
  );
}

/** The commits themselves, read only while the list is open. */
function ChapterCommitList({ path, head }: { path: string; head: string | null }) {
  const commits = useResource(path, () => api.history(path), head);
  if (commits.status === 'failed' && commits.data === undefined) return <p className="mt-1 text-[12.5px] text-bad">{commits.error}</p>;
  if (commits.data === undefined) return <p className="mt-1 text-[12.5px] text-ink-3">Reading commits…</p>;
  if (commits.data.length === 0) return <p className="mt-1 text-[12.5px] text-ink-3">This chapter has not been committed yet.</p>;
  return (
    <>
      {commits.data.map((commit) => (
        <div key={commit.sha} className="flex items-baseline gap-2 border-b border-rule py-1.5 text-[12.5px] last:border-b-0">
          <span className="num shrink-0 text-[11px] text-ink-3">{commit.shortSha}</span>
          <span className="min-w-0 flex-1 truncate text-ink" title={commit.subject}>
            {commit.subject}
          </span>
          <span className="shrink-0 text-[11.5px] text-ink-3" title={commit.author}>
            {formatAgo(commit.date)}
          </span>
        </div>
      ))}
    </>
  );
}

/** The selected section's versions, newest first. Reads its own section only, so nothing of another one can stay on screen. */
function SectionVersions({ sectionRef, head, source }: { sectionRef: string; head: string | null; source: string }) {
  const versions = useResource(sectionRef, () => api.sectionHistory(sectionRef), `${head}\n${source}`);
  const [shown, setShown] = useState(versions.data);
  const [open, setOpen] = useState(0);

  // A new answer opens its first version again. Doing it during the render, rather than in an effect
  // after it, keeps the previous answer's open row from appearing under the new one for a frame.
  if (shown !== versions.data) {
    setShown(versions.data);
    setOpen(0);
  }

  return (
    <>
      {versions.status === 'failed' && <p className="text-[12.5px] text-bad">{versions.error}</p>}
      {versions.data === undefined && versions.status !== 'failed' && <p className="text-[12.5px] text-ink-3">Reading history…</p>}
      {versions.data?.length === 0 && (
        <p className="text-[12.5px] leading-relaxed text-ink-3">This section has no history yet. It appears here once the specification is committed.</p>
      )}
      {versions.data?.map((version, index, all) => {
        const previous = all[index + 1];
        const expanded = open === index;
        return (
          <div key={version.commit?.sha ?? 'working'} className="ui-card overflow-hidden">
            <button type="button" className="block w-full px-3 py-2 text-left" aria-expanded={expanded} onClick={() => setOpen(expanded ? -1 : index)}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-[12.5px] font-medium text-ink">
                  {version.commit ? version.commit.subject : 'Uncommitted changes'}
                </span>
                <span className="num shrink-0 text-[11px] text-ink-3">{version.commit ? version.commit.shortSha : 'working copy'}</span>
              </div>
              <div className="text-[11.5px] text-ink-3">
                {version.commit ? `${version.commit.author} · ${formatAgo(version.commit.date)}` : 'Not yet in a checkpoint'}
              </div>
            </button>
            {expanded && (
              <div className="border-t border-rule p-2">
                {previous ? (
                  <TextDiff before={previous.source} after={version.source} />
                ) : (
                  <>
                    <p className="mb-1.5 px-1 text-[11.5px] text-ink-3">The section as first written.</p>
                    <pre className="ui-mono">{version.source}</pre>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** How the selected section's text has changed, commit by commit. */
export function HistoryTab({ section }: { section: Section }) {
  const git = useApp((s) => s.git);
  const chapter = useApp((s) => s.spec.chapterByKey.get(section.chapterKey));
  const source = chapter ? sectionSource(chapter, section) : '';
  const head = git?.head ?? null;

  if (!git) {
    return (
      <p className="p-3 text-[12.5px] leading-relaxed text-ink-2">
        This workspace is not a git repository, so there is no history to show. Run <code className="rounded bg-code px-1">git init</code> in it to
        keep history and to start runs.
      </p>
    );
  }

  return (
    <div className="space-y-3 p-3">
      {git.dirtySpecFiles.length > 0 && <Checkpoint dirty={git.dirtySpecFiles} />}
      <SectionVersions sectionRef={section.ref} head={head} source={source} />
      {chapter && <ChapterCommits path={chapter.path} head={head} />}
    </div>
  );
}

// ───────────────────────────── Links ─────────────────────────────

function LinkRow({ refId, note }: { refId: string; note?: string }) {
  const section = useApp((s) => s.spec.sectionByRef.get(refId));
  if (!section) return null;
  return (
    <button type="button" className="margin-row !px-1.5" title={refId} onClick={() => select(refId, { scroll: true })}>
      <span className="min-w-0 flex-1 truncate">{section.title}</span>
      <span className="num max-w-[45%] truncate text-[11px] text-ink-3">{note ?? section.chapterKey}</span>
    </button>
  );
}

/** What the selected section links to, and what links to it. */
export function LinksTab({ section }: { section: Section }) {
  const spec = useApp((s) => s.spec);
  const backlinks = useApp((s) => s.backlinks);
  const incoming = backlinks.get(section.ref) ?? [];

  return (
    <div className="space-y-4 p-3">
      <div>
        <div className="ui-label mb-1">Links from this section</div>
        {section.links.length === 0 && (
          <p className="text-[12.5px] leading-relaxed text-ink-3">
            None. Type <span className="ui-kbd">[[</span> while editing to link to another section. Linked sections are sent as context when this one
            is run.
          </p>
        )}
        {section.links.map((link) => {
          const written = `${link.chapter ?? ''}${link.sectionId ? `#${link.sectionId}` : ''}`;
          const resolved = resolveLink(spec, section.chapterKey, link);
          if (resolved.kind === 'section') return <LinkRow key={written} refId={resolved.ref} />;
          if (resolved.kind === 'chapter') {
            const first = spec.chapterByKey.get(resolved.chapterKey)?.sections[0];
            return first ? <LinkRow key={written} refId={first.ref} note="whole chapter" /> : null;
          }
          return (
            <div key={written} className="margin-row !px-1.5 text-bad">
              <span className="num min-w-0 flex-1 truncate text-[11.5px]">[[{written}]]</span>
              <span className="text-[11px]">{resolved.kind === 'ambiguous' ? 'ambiguous' : 'not found'}</span>
            </div>
          );
        })}
      </div>
      <div>
        <div className="ui-label mb-1">Sections linking here</div>
        {incoming.length === 0 && <p className="text-[12.5px] text-ink-3">Nothing links to this section.</p>}
        {incoming.map((ref) => (
          <LinkRow key={ref} refId={ref} />
        ))}
      </div>
    </div>
  );
}
