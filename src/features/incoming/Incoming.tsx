import { Inbox } from 'lucide-react';
import { INCOMING_BEYOND, IncomingEntry, ProposalDecision } from '../../core';
import { acceptIncoming, decideIncoming, openMargin, select } from '../../store/actions';
import { useApp } from '../../store/store';
import { formatAgo, plural } from '../../lib/format';
import { Button } from '../../ui/Button';
import { Popover } from '../../ui/Popover';
import { ProposalList } from '../margin/Proposals';
import { useIncomingView } from './view';

const NO_DECISIONS: Record<string, ProposalDecision> = {};

function IncomingProposalList({ entry, readOnly }: { entry: IncomingEntry; readOnly: boolean }) {
  const decisions = useApp((state) => state.incomingDecisions[entry.id] ?? NO_DECISIONS);
  return (
    <ProposalList
      files={[{ path: entry.path, base: entry.base, proposed: entry.proposed }]}
      decisions={decisions}
      readOnly={readOnly}
      note="Each edit is offered on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it."
      editedSince="it was queued"
      loadingText="Reading what was queued…"
      proposedBy={entry.who}
      showBeyond
      error={null}
      onAccept={(proposal, options) => acceptIncoming(entry.id, proposal, options)}
      onDecide={async (key, decision) => {
        await decideIncoming(entry.id, key, decision);
      }}
    />
  );
}

function EntryHeading({ entry }: { entry: IncomingEntry }) {
  return (
    <p className="incoming-from">
      From <strong>{entry.who}</strong> · {formatAgo(entry.when)}
    </p>
  );
}

export function SectionIncomingBadge({ sectionRef, place }: { sectionRef: string; place: 'page' | 'card' }) {
  const view = useIncomingView();
  const entries = view.sections.get(sectionRef) ?? [];
  if (entries.length === 0) return null;
  return (
    <button
      type="button"
      className={`incoming-badge ${place === 'page' ? 'sec-incoming' : 'gcard-incoming'}`}
      title={`${plural(entries.length, 'change')} queued from a program and waiting for review. Show them.`}
      onClick={() => {
        select(sectionRef);
        openMargin('runs');
      }}
    >
      <Inbox size={11} aria-hidden="true" />
      {entries.length}
    </button>
  );
}

export function ChapterIncoming({ path, readOnly }: { path: string; readOnly: boolean }) {
  const view = useIncomingView();
  const entries = view.chapters.get(path) ?? [];
  if (entries.length === 0) return null;
  return (
    <Popover
      label={`${plural(entries.length, 'chapter-wide change')} queued from a program`}
      trigger={
        <span className="incoming-badge chapter-incoming">
          <Inbox size={11} aria-hidden="true" />
          {entries.length} chapter-wide
        </span>
      }
    >
      <div className="incoming-review">
        {entries.map((entry) => (
          <section key={entry.id} className="incoming-entry">
            <EntryHeading entry={entry} />
            <IncomingProposalList entry={entry} readOnly={readOnly} />
            {view.beyond.has(entry.id) && !readOnly && (
              <div className="mt-2">
                <Button
                  size="sm"
                  title="Decline the chapter-wide part and keep your text"
                  onClick={() => void decideIncoming(entry.id, INCOMING_BEYOND, 'declined')}
                >
                  Keep my chapter as it is
                </Button>
              </div>
            )}
          </section>
        ))}
      </div>
    </Popover>
  );
}

export function IncomingSection({ sectionRef, readOnly }: { sectionRef: string; readOnly: boolean }) {
  const view = useIncomingView();
  const entries = view.sections.get(sectionRef) ?? [];
  if (entries.length === 0) return null;
  return (
    <div className="space-y-2.5">
      <div className="ui-label">Queued from outside Sakuban</div>
      {entries.map((entry) => (
        <section key={entry.id} className="incoming-entry">
          <EntryHeading entry={entry} />
          <IncomingProposalList entry={entry} readOnly={readOnly} />
        </section>
      ))}
    </div>
  );
}

export function IncomingNewChapters({ readOnly, place }: { readOnly: boolean; place: 'page' | 'card' }) {
  const view = useIncomingView();
  if (view.created.size === 0) return null;
  return (
    <>
      {[...view.created].map(([path, entries]) => (
        <article key={path} className={place === 'page' ? 'chapter' : 'gcanvas-incoming'} data-incoming-chapter={path}>
          <div className={place === 'page' ? 'chapter-rule' : 'ggroup-label'}>
            <span className="num">{path}</span>
            <span className="incoming-note">{plural(entries.length, 'queued chapter')} · not in your folder yet</span>
            <ChapterIncoming path={path} readOnly={readOnly} />
          </div>
        </article>
      ))}
    </>
  );
}
