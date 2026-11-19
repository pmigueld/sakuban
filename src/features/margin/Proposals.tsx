import { useMemo, useState } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import { Proposal, ProposalDecision, ProposalFile, ProposalKind, Run, chapterKeyOf, listProposals } from '../../core';
import { api } from '../../api/client';
import { acceptProposal, askAboutChapter, decideProposal, select } from '../../store/actions';
import { useApp } from '../../store/store';
import { plural } from '../../lib/format';
import { useResource } from '../../lib/useResource';
import { Button } from '../../ui/Button';
import { confirm } from '../../ui/confirm';
import { TextDiff } from '../runs/DiffView';

const KIND: Record<ProposalKind, string> = {
  change: 'Rewords this section',
  add: 'Adds a section',
  remove: 'Removes this section and what is beneath it',
  'new-chapter': 'Adds a chapter',
  'remove-chapter': 'Removes this chapter',
};

const ACCEPT: Record<ProposalKind, string> = {
  change: 'Accept',
  add: 'Add it',
  remove: 'Remove it',
  'new-chapter': 'Add the chapter',
  'remove-chapter': 'Remove the chapter',
};

interface ProposalActions {
  /** Writes the proposal into the document. False when it could not be applied. */
  onAccept: (proposal: Proposal) => Promise<boolean>;
  /** Records a decision on the proposal, or forgets it when the decision is null. */
  onDecide: (key: string, decision: ProposalDecision | null) => Promise<void>;
}

function ProposalCard({ proposal, readOnly, editedSince, onAccept, onDecide }: ProposalActions & { proposal: Proposal; readOnly: boolean; editedSince: string }) {
  const [busy, setBusy] = useState(false);
  const chapterKey = chapterKeyOf(proposal.path);
  const ref = proposal.sectionId ? `${chapterKey}#${proposal.sectionId}` : null;
  const destructive = proposal.kind === 'remove' || proposal.kind === 'remove-chapter';

  const accept = async () => {
    if (
      destructive &&
      !(await askAboutChapter(chapterKey, () =>
        confirm({
          title: `${KIND[proposal.kind]}: “${proposal.title}”`,
          body: `The text is removed from ${proposal.path}.`,
          confirmLabel: ACCEPT[proposal.kind],
          danger: true,
        })
      ))
    )
      return;
    setBusy(true);
    await onAccept(proposal);
    setBusy(false);
  };

  return (
    <article className="ui-card p-2.5" data-proposal={proposal.key}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {ref ? (
            <button type="button" className="wikilink block max-w-full truncate text-left text-[13px] font-medium" title="Show this section in the document" onClick={() => select(ref, { scroll: true })}>
              {proposal.title}
            </button>
          ) : (
            <span className="block truncate text-[13px] font-medium text-ink">{proposal.title}</span>
          )}
          <p className="text-[11.5px] text-ink-3">
            {KIND[proposal.kind]} · <span className="num">{proposal.path}</span>
          </p>
        </div>
      </header>
      {proposal.edited && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-warn">
          You have changed this text since {editedSince}. The comparison is with your text as it is now; accepting replaces it.
        </p>
      )}
      <div className="mt-2">
        <TextDiff before={proposal.current} after={proposal.proposed} />
      </div>
      {!readOnly && (
        <div className="mt-2 flex gap-1.5">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void accept()}>
            <Check size={12} /> {ACCEPT[proposal.kind]}
          </Button>
          <Button size="sm" disabled={busy} title="Leave your text as it is and take this off the list" onClick={() => void onDecide(proposal.key, 'declined')}>
            <X size={12} /> Decline
          </Button>
        </div>
      )}
    </article>
  );
}

export interface ProposalListProps extends ProposalActions {
  /** The specification files the source changed; null while they are being read. */
  files: ProposalFile[] | null;
  decisions: Record<string, ProposalDecision>;
  readOnly: boolean;
  /** What edited the specification, in one sentence: the run's worktree, or a branch. */
  note: string;
  /** How the source's starting point is named when warning that the author changed the text since. */
  editedSince: string;
  /** Said while `files` is being read. */
  loadingText: string;
  /** What made the proposals, for the sentence about a document that already matches: "this run". */
  proposedBy: string;
  /** Whether the whole-file comparisons of changes that cannot be taken a section at a time are shown here. */
  showBeyond?: boolean;
  error: string | null;
}

/**
 * Edits to the specification, one section at a time, each compared with the author's text as it is
 * now. Nothing here is part of the specification until the author accepts it.
 */
export function ProposalList({
  files,
  decisions,
  readOnly,
  note,
  editedSince,
  loadingText,
  proposedBy,
  showBeyond = false,
  error,
  onAccept,
  onDecide,
}: ProposalListProps) {
  const chapters = useApp((s) => s.files);
  const [showDeclined, setShowDeclined] = useState(false);

  const set = useMemo(() => {
    if (!files) return null;
    const byPath = new Map(chapters.map((f) => [f.path, f.content]));
    return listProposals(files, (path) => byPath.get(path) ?? null);
  }, [files, chapters]);

  if (error) return <p className="text-[12.5px] text-bad">{error}</p>;
  if (!set) return <p className="text-[12.5px] text-ink-3">{loadingText}</p>;

  const open = set.proposals.filter((p) => decisions[p.key] !== 'declined');
  const declined = set.proposals.filter((p) => decisions[p.key] === 'declined');
  const accepted = Object.values(decisions).filter((d) => d === 'accepted').length;

  return (
    <div className="space-y-2.5">
      <p className="text-[12px] leading-snug text-ink-3">{note}</p>
      {open.length === 0 && (
        <p className="text-[12.5px] text-ink-2">
          {set.proposals.length === 0 && set.beyond.length === 0 && accepted === 0
            ? `Your specification already says everything ${proposedBy} proposed.`
            : 'Nothing is waiting for a decision.'}
          {accepted > 0 ? ` ${plural(accepted, 'proposal')} accepted.` : ''}
        </p>
      )}
      {open.map((proposal) => (
        <ProposalCard key={proposal.key} proposal={proposal} readOnly={readOnly} editedSince={editedSince} onAccept={onAccept} onDecide={onDecide} />
      ))}
      {set.beyond.length > 0 && (
        <p className="run-note text-[12px] leading-snug text-ink-2">
          Some changes cannot be taken a section at a time: front matter or opening text, sections that were moved, or a chapter you no longer have.{' '}
          {showBeyond ? 'The whole files are compared below.' : <>The file diff below shows them in <span className="num">{set.beyond.join(', ')}</span>.</>}
        </p>
      )}
      {showBeyond &&
        set.beyond.map((path) => {
          const file = files?.find((candidate) => candidate.path === path);
          if (!file) return null;
          return (
            <details key={path} className="ui-card p-2.5">
              <summary className="num cursor-pointer text-[12px] text-ink-2">{path}</summary>
              <div className="mt-2">
                <TextDiff before={file.base ?? ''} after={file.proposed ?? ''} />
              </div>
            </details>
          );
        })}
      {declined.length > 0 && (
        <div>
          <Button variant="quiet" size="sm" className="-ml-1.5" aria-expanded={showDeclined} onClick={() => setShowDeclined((v) => !v)}>
            {plural(declined.length, 'proposal')} declined
          </Button>
          {showDeclined &&
            declined.map((proposal) => (
              <div key={proposal.key} className="flex items-center justify-between gap-2 py-0.5 text-[12px] text-ink-2">
                <span className="min-w-0 truncate">
                  {proposal.title} <span className="text-ink-3">· {KIND[proposal.kind].toLowerCase()}</span>
                </span>
                {!readOnly && (
                  <Button variant="quiet" size="sm" className="shrink-0" onClick={() => void onDecide(proposal.key, null)}>
                    <Undo2 size={12} /> Reconsider
                  </Button>
                )}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

/** A run's edits to the specification, read from the run's proposals route. */
export function Proposals({ run, readOnly }: { run: Run; readOnly: boolean }) {
  // The head changes when the run commits more, which may give it more proposals to offer.
  const head = run.outcome?.headCommit ?? null;
  const proposals = useResource(`run:${run.id}`, () => api.runProposals(run.id), head);
  return (
    <>
      {proposals.status === 'failed' && proposals.data !== undefined && (
        <p className="mb-2 text-[11.5px] text-warn">The run’s proposals could not be read again: {proposals.error}</p>
      )}
      <ProposalList
        files={proposals.data?.files ?? null}
        decisions={run.proposalDecisions ?? {}}
        readOnly={readOnly}
        note="This run edited the specification in its worktree. Each edit is offered here on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it."
        editedSince="the run started"
        loadingText="Reading what the run proposes…"
        proposedBy="this run"
        error={proposals.status === 'failed' && proposals.data === undefined ? proposals.error : null}
        onAccept={(proposal) => acceptProposal(run.id, proposal)}
        onDecide={(key, decision) => decideProposal(run.id, key, decision)}
      />
    </>
  );
}
