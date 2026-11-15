import { useEffect, useMemo, useState } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import { Proposal, ProposalFile, ProposalKind, Run, chapterKeyOf, listProposals } from '../../core';
import { api } from '../../api/client';
import { acceptProposal, askAboutChapter, decideProposal, select } from '../../store/actions';
import { useApp } from '../../store/store';
import { plural } from '../../lib/format';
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

function ProposalCard({ run, proposal, readOnly }: { run: Run; proposal: Proposal; readOnly: boolean }) {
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
    await acceptProposal(run.id, proposal);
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
          You have changed this text since the run started. The comparison is with your text as it is now; accepting replaces it.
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
          <Button size="sm" disabled={busy} title="Leave your text as it is and take this off the list" onClick={() => void decideProposal(run.id, proposal.key, 'declined')}>
            <X size={12} /> Decline
          </Button>
        </div>
      )}
    </article>
  );
}

/**
 * A run's edits to the specification, one section at a time, each compared with the author's text
 * as it is now. Nothing here is part of the specification until the author accepts it.
 */
export function Proposals({ run, readOnly }: { run: Run; readOnly: boolean }) {
  const files = useApp((s) => s.files);
  const [changed, setChanged] = useState<ProposalFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDeclined, setShowDeclined] = useState(false);
  const head = run.outcome?.headCommit ?? null;

  useEffect(() => {
    let cancelled = false;
    setChanged(null);
    setError(null);
    api
      .runProposals(run.id)
      .then((result) => !cancelled && setChanged(result.files))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [run.id, head]);

  const set = useMemo(() => {
    if (!changed) return null;
    const byPath = new Map(files.map((f) => [f.path, f.content]));
    return listProposals(changed, (path) => byPath.get(path) ?? null);
  }, [changed, files]);

  if (error) return <p className="text-[12.5px] text-bad">{error}</p>;
  if (!set) return <p className="text-[12.5px] text-ink-3">Reading what the run proposes…</p>;

  const decisions = run.proposalDecisions ?? {};
  const open = set.proposals.filter((p) => decisions[p.key] !== 'declined');
  const declined = set.proposals.filter((p) => decisions[p.key] === 'declined');
  const accepted = Object.values(decisions).filter((d) => d === 'accepted').length;

  return (
    <div className="space-y-2.5">
      <p className="text-[12px] leading-snug text-ink-3">
        This run edited the specification in its worktree. Each edit is offered here on its own and compared with your text as it is now. Nothing
        becomes part of your specification unless you accept it.
      </p>
      {open.length === 0 && (
        <p className="text-[12.5px] text-ink-2">
          {set.proposals.length === 0 && set.beyond.length === 0 && accepted === 0
            ? 'Your specification already says everything this run proposed.'
            : 'Nothing is waiting for a decision.'}
          {accepted > 0 ? ` ${plural(accepted, 'proposal')} accepted.` : ''}
        </p>
      )}
      {open.map((proposal) => (
        <ProposalCard key={proposal.key} run={run} proposal={proposal} readOnly={readOnly} />
      ))}
      {set.beyond.length > 0 && (
        <p className="run-note text-[12px] leading-snug text-ink-2">
          Some changes cannot be taken a section at a time: front matter or opening text, sections that were moved, or a chapter you no longer have.
          The file diff below shows them in <span className="num">{set.beyond.join(', ')}</span>.
        </p>
      )}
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
                  <Button variant="quiet" size="sm" className="shrink-0" onClick={() => void decideProposal(run.id, proposal.key, null)}>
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
