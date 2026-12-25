use rune::Tx;
use sakuban_core::{MergeChoice, Proposal, ProposalDecision};

use crate::state::AppState;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProposalApplyOutcome {
    Applied,
    Refused,
    Stale,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProposalApplyOptions {
    pub choices: Option<Vec<MergeChoice>>,
    pub consent_to_remove_edits: bool,
}

pub fn apply_proposal_outcome(
    _state: &mut AppState,
    _tx: &mut Tx,
    _proposal: &Proposal,
    _options: ProposalApplyOptions,
    _then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    todo!()
}

pub fn apply_proposal(
    state: &mut AppState,
    tx: &mut Tx,
    proposal: &Proposal,
    options: ProposalApplyOptions,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    apply_proposal_outcome(state, tx, proposal, options, move |state, tx, outcome| then(state, tx, outcome == ProposalApplyOutcome::Applied));
}

pub fn accept_proposal(
    _state: &mut AppState,
    _tx: &mut Tx,
    _run_id: &str,
    _proposal: &Proposal,
    _options: ProposalApplyOptions,
    _then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    todo!()
}

pub fn accept_incoming(
    _state: &mut AppState,
    _tx: &mut Tx,
    _entry_id: &str,
    _proposal: &Proposal,
    _options: ProposalApplyOptions,
    _then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    todo!()
}

pub fn decide_incoming(
    _state: &mut AppState,
    _tx: &mut Tx,
    _entry_id: &str,
    _key: &str,
    _decision: Option<ProposalDecision>,
    _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    todo!()
}

pub fn decide_proposal(
    _state: &mut AppState,
    _tx: &mut Tx,
    _run_id: &str,
    _key: &str,
    _decision: Option<ProposalDecision>,
    _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    todo!()
}
