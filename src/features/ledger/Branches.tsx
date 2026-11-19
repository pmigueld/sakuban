import { useMemo, useState } from 'react';
import type { BranchInfo, BranchProposals, ProposalDecision } from '../../core';
import { listProposals } from '../../core';
import { api } from '../../api/client';
import { acceptBranchProposal, decideBranchProposal } from '../../store/actions';
import { getState, useApp } from '../../store/store';
import { formatDateTime, plural } from '../../lib/format';
import { useResource } from '../../lib/useResource';
import { ProposalList } from '../margin/Proposals';

/** One branch, and how many of its proposals are still undecided; null when they could not be read. */
interface BranchRow {
  info: BranchInfo;
  open: number | null;
}

/**
 * Reads every branch that changed the specification, with its proposals, so the list can say what is
 * left before one is opened. A branch whose proposals cannot be read still appears, without a count.
 */
async function readBranches(): Promise<BranchRow[]> {
  const branches = await api.branches();
  const chapters = new Map(getState().files.map((file) => [file.path, file.content]));
  return Promise.all(
    branches.map(async (info) => {
      try {
        const proposals = await api.branchProposals(info.name);
        const set = listProposals(proposals.files, (path) => chapters.get(path) ?? null);
        return { info, open: set.proposals.filter((proposal) => proposals.decisions[proposal.key] !== 'declined').length };
      } catch {
        return { info, open: null };
      }
    })
  );
}

/** The proposals of one branch, read as a resource of its own: what another branch shows never stays on screen. */
function BranchPanel({
  branch,
  revision,
  readOnly,
  onDecided,
}: {
  branch: string;
  revision: unknown;
  readOnly: boolean;
  onDecided: () => void;
}) {
  const proposals = useResource(`branch:${branch}`, () => api.branchProposals(branch), revision);
  const data: BranchProposals | undefined = proposals.data;
  const decide = async (key: string, decision: ProposalDecision | null) => {
    if (await decideBranchProposal(branch, key, decision)) onDecided();
  };

  return (
    <section className="ui-card mt-3 p-3" aria-label={`Proposals from ${branch}`}>
      <header className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-serif text-[1.05rem] font-semibold text-ink">{branch}</h3>
        {data && (
          <p className="num text-[11px] text-ink-3" title={`Left your commit at ${data.base}`}>
            {data.base.slice(0, 7)} … {data.tip.slice(0, 7)}
          </p>
        )}
      </header>
      {proposals.status === 'failed' && proposals.data !== undefined && (
        <p className="mb-2 text-[11.5px] text-warn">The branch could not be read again: {proposals.error}</p>
      )}
      <ProposalList
        files={data?.files ?? null}
        decisions={data?.decisions ?? {}}
        readOnly={readOnly}
        note="This branch edits the specification. Each edit is offered here on its own and compared with your text as it is now; nothing is checked out, and nothing becomes part of your specification unless you accept it."
        editedSince="the branch left your current commit"
        loadingText="Reading what the branch proposes…"
        proposedBy="this branch"
        showBeyond
        error={proposals.status === 'failed' && proposals.data === undefined ? proposals.error : null}
        onAccept={async (proposal) => {
          const applied = await acceptBranchProposal(branch, proposal);
          onDecided();
          return applied;
        }}
        onDecide={decide}
      />
    </section>
  );
}

/**
 * The local branches, other than the author's own and the runs', that changed the specification.
 * Opening one offers its edits a section at a time, as a run's proposals are offered; accepting
 * writes that section into the document, and nothing is ever checked out.
 */
export function Branches({ readOnly }: { readOnly: boolean }) {
  const git = useApp((s) => s.git);
  const files = useApp((s) => s.files);
  // A decision does not touch git, so it counts as a reason to read again by itself.
  const [decisions, setDecisions] = useState(0);
  // Read again when the repository moves or any chapter changes, and after a decision.
  const revision = useMemo(() => ({ git, files, decisions }), [git, files, decisions]);
  const branches = useResource('branches', readBranches, revision);
  const [openName, setOpenName] = useState<string | null>(null);
  const rows = branches.data ?? [];
  // A branch merged or deleted while it was open closes with its row.
  const open = openName !== null && rows.some((row) => row.info.name === openName) ? openName : null;

  return (
    <>
      <h2 className="mt-12 font-serif text-[1.2rem] font-semibold text-ink">Branches that changed the specification</h2>
      {branches.status === 'failed' && rows.length === 0 ? (
        // Whether this is the first read or a later one, an empty screen here would claim there is nothing to review.
        <p className="mt-2 text-[13px] text-ink-3">The branches could not be listed: {branches.error}</p>
      ) : branches.data === undefined ? (
        <p className="mt-2 text-[13px] text-ink-3">Reading branches…</p>
      ) : rows.length === 0 ? (
        <p className="mt-2 text-[13px] text-ink-3">None. No other local branch has changed the specification.</p>
      ) : (
        <>
          <ul className="worktrees mt-3">
            {rows.map((row) => {
              const { info } = row;
              return (
                <li key={info.name}>
                  <button
                    type="button"
                    className="ui-card worktree w-full text-left"
                    data-open="true"
                    aria-expanded={open === info.name}
                    onClick={() => setOpenName((name) => (name === info.name ? null : info.name))}
                  >
                    <span className="worktree-path">{info.name}</span>
                    <span className="worktree-meta">
                      <span className="num">{info.tip.slice(0, 7)}</span>
                      <span>{formatDateTime(info.tipAt)}</span>
                      <span>{plural(info.specFiles, 'file')} changed</span>
                      <span>
                        {row.open === null
                          ? 'Proposals could not be read'
                          : row.open === 0
                            ? 'Nothing left to decide'
                            : `${plural(row.open, 'proposal')} to decide`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {branches.status === 'failed' && <p className="mt-2 text-[11.5px] text-warn">The branches could not be read again: {branches.error}</p>}
          {open !== null && <BranchPanel branch={open} revision={revision} readOnly={readOnly} onDecided={() => setDecisions((n) => n + 1)} />}
        </>
      )}
    </>
  );
}
