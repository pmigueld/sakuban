import { useEffect, useMemo, useRef, useState } from 'react';
import { useMachine } from '@xstate/react';
import { fromPromise } from 'xstate';
import { Check, Undo2, X } from 'lucide-react';
import {
  MergeChoice,
  MergeConflict,
  Proposal,
  ProposalDecision,
  ProposalFile,
  ProposalKind,
  Run,
  chapterKeyOf,
  listProposals,
  merge,
} from '../../core';
import { api } from '../../api/client';
import {
  ProposalApplyOptions,
  ProposalApplyOutcome,
  acceptProposal,
  askAboutChapter,
  decideProposal,
  select,
} from '../../store/actions';
import { useApp } from '../../store/store';
import { plural } from '../../lib/format';
import { useResource } from '../../lib/useResource';
import { Button } from '../../ui/Button';
import { confirm } from '../../ui/confirm';
import { TextDiff } from '../runs/DiffView';
import { ProposalApply, ProposalApplyRequest, proposalReviewMachine } from './proposalReviewMachine';

const KINDS: Record<ProposalKind, { word: string; accept: string }> = {
  change: { word: 'Rewords this section', accept: 'Accept' },
  add: { word: 'Adds a section', accept: 'Add it' },
  remove: { word: 'Removes this section and what is beneath it', accept: 'Remove it' },
  'new-chapter': { word: 'Adds a chapter', accept: 'Add the chapter' },
  'remove-chapter': { word: 'Removes this chapter', accept: 'Remove the chapter' },
};

const CHOICES: Array<{ value: MergeChoice; label: string }> = [
  { value: 'mine', label: 'Yours' },
  { value: 'theirs', label: 'Theirs' },
  { value: 'both', label: 'Both' },
];

const sideShape = (text: string, deleted: boolean): 'deleted' | 'blank' | 'text' => (deleted ? 'deleted' : text === '' ? 'blank' : 'text');

const sideWords = (text: string, deleted: boolean): string => (deleted ? 'Deleted' : text === '' ? 'A blank line' : text);

const reviewLogic = proposalReviewMachine.provide({
  actors: {
    apply: fromPromise<ProposalApplyOutcome, ProposalApplyRequest>(({ input }) =>
      input.apply(input.proposal, { choices: input.choices, consented: input.consented })
    ),
  },
});

interface ProposalActions {
  onAccept: (proposal: Proposal, options?: ProposalApplyOptions) => Promise<boolean | ProposalApplyOutcome>;
  onDecide: (key: string, decision: ProposalDecision | null) => Promise<boolean>;
}

function ProposalCard({
  proposal,
  readOnly,
  editedSince,
  proposedBy,
  onAccept,
  onDecide,
}: ProposalActions & { proposal: Proposal; readOnly: boolean; editedSince: string; proposedBy: string }) {
  const chapterKey = chapterKeyOf(proposal.path);
  const ref = proposal.sectionId ? `${chapterKey}#${proposal.sectionId}` : null;
  const destructive = proposal.kind === 'remove' || proposal.kind === 'remove-chapter';
  const theirWord = proposedBy.replace(/^this /, '');
  const merged = useMemo(
    () => (proposal.kind === 'change' && proposal.edited ? merge(proposal.base, proposal.current, proposal.proposed) : null),
    [proposal]
  );
  const conflicts: MergeConflict[] = merged && !merged.clean ? merged.conflicts : [];

  const apply: ProposalApply = async (target, options) => {
    const result = await onAccept(target, {
      ...(options.choices === null ? {} : { choices: options.choices }),
      consentToRemoveEdits: options.consented,
    });
    return typeof result === 'boolean' ? (result ? 'applied' : 'refused') : result;
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const declineRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  declineRef.current = () => onDecide(proposal.key, 'declined');
  const [review, send] = useMachine(reviewLogic, {
    input: {
      proposal,
      conflicts: conflicts.length,
      apply: (target: Proposal, options: { choices: MergeChoice[] | null; consented: boolean }) => applyRef.current(target, options),
      decline: () => declineRef.current(),
    },
  });
  const phase = review.value as string;
  const choices = review.context.choices;
  const everyChoice = conflicts.length > 0 && choices.length === conflicts.length && choices.every((choice) => choice !== null);

  useEffect(() => {
    send({ type: 'REFRESH', proposal, conflicts: conflicts.length });
  }, [send, proposal, conflicts.length]);

  const accept = async () => {
    if (destructive) {
      const body = proposal.edited
        ? `The text is removed from ${proposal.path}, along with the changes you made since ${editedSince}.`
        : `The text is removed from ${proposal.path}.`;
      if (
        !(await askAboutChapter(chapterKey, () =>
          confirm({
            title: `${KINDS[proposal.kind].word}: “${proposal.title}”`,
            body,
            confirmLabel: KINDS[proposal.kind].accept,
            danger: true,
          })
        ))
      )
        return;
    }
    send({ type: 'ACCEPT', consented: destructive });
  };

  const decline = () => send({ type: 'DECLINE' });

  const conflictBlock = (conflict: MergeConflict, index: number) => {
    const choice = choices[index] ?? null;
    return (
      <div key={index} className="ui-card mt-1.5 p-2" data-conflict={index}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="ui-label">
            Overlapping part {index + 1} of {conflicts.length}
          </span>
          {!readOnly && phase === 'choosing' && (
            <div role="group" aria-label={`What to keep in part ${index + 1}`} className="flex gap-1">
              {CHOICES.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={choice === option.value ? 'primary' : 'default'}
                  aria-pressed={choice === option.value}
                  data-choice={option.value}
                  onClick={() => send({ type: 'CHOOSE', index, choice: option.value })}
                >
                  {option.value === 'theirs' ? `The ${theirWord}’s` : option.label}
                </Button>
              ))}
            </div>
          )}
        </div>
        <div className="mt-1.5 space-y-1.5">
          <div data-side="mine">
            <div className="text-[10.5px] uppercase tracking-wide text-ink-3">Yours</div>
            <pre className="num mt-0.5 whitespace-pre-wrap break-words text-[11px] text-ink" data-shape={sideShape(conflict.mine, conflict.mineDeleted)}>
              {sideWords(conflict.mine, conflict.mineDeleted)}
            </pre>
          </div>
          <div data-side="theirs">
            <div className="text-[10.5px] uppercase tracking-wide text-ink-3">The {theirWord}’s</div>
            <pre className="num mt-0.5 whitespace-pre-wrap break-words text-[11px] text-ink" data-shape={sideShape(conflict.theirs, conflict.theirsDeleted)}>
              {sideWords(conflict.theirs, conflict.theirsDeleted)}
            </pre>
          </div>
        </div>
      </div>
    );
  };

  return (
    <article className="ui-card p-2.5" data-proposal={proposal.key} data-phase={phase}>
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
            {KINDS[proposal.kind].word} · <span className="num">{proposal.path}</span>
          </p>
        </div>
      </header>
      {proposal.edited && proposal.kind === 'change' && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-warn">
          {merged?.clean
            ? `You have changed this text since ${editedSince}. Your changes are kept, and the ${theirWord}’s are merged around them: accepting writes the result below.`
            : conflicts.length > 0
              ? `You have changed this text since ${editedSince}. Your lines and the ${theirWord}’s overlap in the parts below; choose what to keep in each.`
              : `You have changed this text since ${editedSince}. The comparison is with your text as it is now.`}
        </p>
      )}
      {proposal.edited && proposal.kind !== 'change' && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-warn">
          You have changed this text since {editedSince}. Accepting removes your changes too.
        </p>
      )}
      <div className="mt-2">
        <TextDiff before={proposal.current} after={merged?.clean ? merged.text : proposal.proposed} />
      </div>
      {conflicts.length > 0 && <div className="mt-1">{conflicts.map(conflictBlock)}</div>}
      {!readOnly && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {phase === 'reviewing' && (
            <>
              <Button variant="primary" size="sm" onClick={() => void accept()}>
                <Check size={12} /> {conflicts.length > 0 ? 'Choose what to keep' : KINDS[proposal.kind].accept}
              </Button>
              <Button size="sm" title="Leave your text as it is and take this off the list" onClick={decline}>
                <X size={12} /> Decline
              </Button>
            </>
          )}
          {phase === 'choosing' && (
            <>
              <Button variant="primary" size="sm" disabled={!everyChoice} title={everyChoice ? 'Apply your choices' : 'Choose what to keep in each overlapping part first'} onClick={() => send({ type: 'APPLY' })}>
                <Check size={12} /> Apply the choices
              </Button>
              <Button size="sm" onClick={() => send({ type: 'BACK' })}>
                Back
              </Button>
            </>
          )}
          {phase === 'applying' && (
            <Button variant="primary" size="sm" disabled>
              Applying…
            </Button>
          )}
          {phase === 'declining' && (
            <Button size="sm" disabled>
              Declining…
            </Button>
          )}
          {(phase === 'refused' || phase === 'stale') && (
            <>
              <p className={'text-[11.5px] leading-snug ' + (phase === 'stale' ? 'text-warn' : 'text-bad')} data-review-note={phase}>
                {phase === 'stale'
                  ? 'The text changed while you were deciding, so nothing was applied. Look again to see it as it is now.'
                  : 'That did not go through. The notice says why.'}
              </p>
              <Button size="sm" onClick={() => send({ type: 'REVIEW' })}>
                <Undo2 size={12} /> Look again
              </Button>
            </>
          )}
          {phase === 'done' && <p className="text-[11.5px] text-ok">Applied.</p>}
          {phase === 'declined' && <p className="text-[11.5px] text-ink-3">Declined.</p>}
        </div>
      )}
    </article>
  );
}

interface ProposalListProps extends ProposalActions {
  files: ProposalFile[] | null;
  decisions: Record<string, ProposalDecision>;
  readOnly: boolean;
  note: string;
  editedSince: string;
  loadingText: string;
  proposedBy: string;
  showBeyond?: boolean;
  error: string | null;
}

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

  const open = set.proposals.filter((p) => decisions[p.key] !== 'declined' && decisions[p.key] !== 'accepted');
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
        <ProposalCard
          key={proposal.key}
          proposal={proposal}
          readOnly={readOnly}
          editedSince={editedSince}
          proposedBy={proposedBy}
          onAccept={onAccept}
          onDecide={onDecide}
        />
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
                  {proposal.title} <span className="text-ink-3">· {KINDS[proposal.kind].word.toLowerCase()}</span>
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

export function Proposals({ run, readOnly }: { run: Run; readOnly: boolean }) {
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
        onAccept={(proposal, options) => acceptProposal(run.id, proposal, options)}
        onDecide={(key, decision) => decideProposal(run.id, key, decision)}
      />
    </>
  );
}
