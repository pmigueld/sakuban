import { DocumentState } from '../../types';
import { addChildCards, addNote, completeCard, updateCard } from '../specOps';
import { SpecProposal } from './types';

/**
 * Applies an accepted proposal to the live spec as `actor`, through the same operations the
 * CLI and MCP server use (so revisions, claims and the card log behave identically).
 * Throws SpecError when the card is missing, claimed by someone else, etc.
 */
export function applyProposal(doc: DocumentState, proposal: SpecProposal, actor: string): { doc: DocumentState; focusId: string } {
  const note = proposal.rationale ? { note: proposal.rationale } : {};
  switch (proposal.action) {
    case 'update_card': {
      const patch: Parameters<typeof updateCard>[3] = {};
      if (proposal.title !== undefined) patch.title = proposal.title;
      if (proposal.body !== undefined) patch.body = proposal.body;
      if (proposal.status !== undefined) patch.status = proposal.status;
      if (proposal.role !== undefined) patch.role = proposal.role;
      if (proposal.acceptance !== undefined) patch.acceptance = proposal.acceptance;
      return { doc: updateCard(doc, proposal.cardId, actor, patch, { ...note, force: true }), focusId: proposal.cardId };
    }
    case 'add_child': {
      const result = addChildCards(doc, proposal.cardId, actor, [
        {
          title: proposal.title || 'New card',
          body: proposal.body,
          role: proposal.role,
          status: proposal.status,
          acceptance: proposal.acceptance,
        },
      ], note);
      return { doc: result.doc, focusId: result.ids[0] };
    }
    case 'add_note':
      return { doc: addNote(doc, proposal.cardId, actor, proposal.note || proposal.rationale), focusId: proposal.cardId };
    case 'complete_card':
      return {
        doc: completeCard(doc, proposal.cardId, actor, proposal.outcome || proposal.body || '', { ...note, force: true }),
        focusId: proposal.cardId,
      };
  }
}

/** One-line description of a proposal for lists and toasts. */
export function describeProposal(p: SpecProposal, titleOf: (id: string) => string): string {
  const card = `“${titleOf(p.cardId)}”`;
  switch (p.action) {
    case 'update_card': {
      const fields = (['title', 'body', 'status', 'role', 'acceptance'] as const).filter((k) => p[k] !== undefined);
      return `Update ${fields.join(', ') || 'nothing'} of ${card}`;
    }
    case 'add_child':
      return `Add “${p.title ?? 'New card'}” under ${card}`;
    case 'add_note':
      return `Note on ${card}`;
    case 'complete_card':
      return `Mark ${card} done`;
  }
}
