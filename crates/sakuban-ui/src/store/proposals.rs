use rune::Tx;
use sakuban_core::{
    Chapter, MergeChoice, MergeResult, Proposal, ProposalDecision, ProposalKind, Reply, Request, chapter_key_of, delete_section, insert_source, merge,
    parse_chapter, replace_section_source, resolve_merge, section_source, structural_damage, subtree_source,
};

use super::edit_queue::{Change, Outcome};
use super::files::apply_files;
use super::notices::notify;
use super::run_actions::{attempt, decide_about_run};
use super::sections::{ChapterEdit, on_section, section_in};
use super::sync::{apply_incoming, reason_of};
use super::writing::ask_edit;
use crate::state::{AppState, NoticeKind};

const STALE: &str = "The text this proposal applies to has changed, so it was not applied. The proposal now shows the difference from the new text.";
const OVERLAPS: &str = "Your text and the proposed text change the same lines. Choose what to keep for each overlapping part, then accept again.";
const REMOVES_EDITS: &str =
    "You changed this text after the change was proposed, so accepting would remove those changes too. Accept only if you mean to lose them.";
const SWALLOWS: &str = "Accepting this would swallow or change other sections, usually because of a code fence that is not closed. Edit it in by hand instead.";
const NOT_APPLIED: &str = "The proposal could not be applied";
const NOT_DECIDED: &str = "The decision could not be saved";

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

fn keeps_every_section(before: &Chapter, content: &str) -> bool {
    let after = parse_chapter(&before.path, content.into(), None);
    let mut wanted = before.sections.iter().peekable();
    for section in &after.sections {
        wanted.next_if(|wanted| section.id == wanted.id && section.level == wanted.level);
    }
    wanted.peek().is_none()
}

fn merged(proposal: &Proposal, choices: Option<&[MergeChoice]>) -> Option<String> {
    let Proposal { base, current, proposed, .. } = proposal;
    if !proposal.edited {
        return Some(proposed.clone());
    }
    match merge(base, current, proposed) {
        MergeResult::Clean(text) => Some(text),
        MergeResult::Conflicts(conflicts) => {
            choices.filter(|choices| choices.len() == conflicts.len()).map(|choices| resolve_merge(base, current, proposed, choices))
        }
    }
}

fn change(proposal: Proposal, choices: Option<Vec<MergeChoice>>) -> Option<(String, ChapterEdit)> {
    let reference = format!("{}#{}", chapter_key_of(&proposal.path), proposal.section_id.as_deref()?);
    on_section(&reference, move |chapter, section| {
        if section_source(chapter, section) != proposal.current {
            return Change::Stale;
        }
        let Some(next) = merged(&proposal, choices.as_deref()) else { return Change::Stop(OVERLAPS.into()) };
        let content = replace_section_source(chapter, section, &next);
        let after = parse_chapter(&chapter.path, content.as_str().into(), None);
        if structural_damage(chapter, &after, &section.id).is_empty() { Change::write(content) } else { Change::Stop(SWALLOWS.into()) }
    })
}

fn removal(proposal: Proposal) -> Option<(String, ChapterEdit)> {
    let reference = format!("{}#{}", chapter_key_of(&proposal.path), proposal.section_id.as_deref()?);
    on_section(
        &reference,
        move |chapter, section| {
            if subtree_source(chapter, section) == proposal.current { Change::write(delete_section(chapter, section)) } else { Change::Stale }
        },
    )
}

fn addition(proposal: Proposal) -> (String, ChapterEdit) {
    let key = chapter_key_of(&proposal.path);
    let id = proposal.key.strip_prefix(&format!("{}#", proposal.path)).map(str::to_owned);
    let add = move |chapter: &Chapter| {
        if let Some(there) = id.as_ref().and_then(|id| section_in(chapter, id)) {
            return if section_source(chapter, there) == proposal.proposed { Change::Unchanged } else { Change::Stale };
        }
        let before = proposal.before_id.as_ref().and_then(|id| section_in(chapter, id));
        if before.is_none() && proposal.before_id.is_some() {
            return Change::Stale;
        }
        let content = insert_source(chapter, before, proposal.insert.as_ref().unwrap_or(&proposal.proposed));
        if keeps_every_section(chapter, &content) { Change::write(content) } else { Change::Stop(SWALLOWS.into()) }
    };
    (key, Box::new(add))
}

pub fn apply_proposal_outcome(
    state: &mut AppState,
    tx: &mut Tx,
    proposal: &Proposal,
    options: ProposalApplyOptions,
    then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    let loses_edits = proposal.edited && !options.consent_to_remove_edits;
    let edit = match proposal.kind {
        ProposalKind::Change => change(proposal.clone(), options.choices),
        ProposalKind::Add => Some(addition(proposal.clone())),
        ProposalKind::Remove | ProposalKind::RemoveChapter if loses_edits => return say(state, tx, Outcome::Stopped(REMOVES_EDITS.into()), then),
        ProposalKind::Remove => removal(proposal.clone()),
        ProposalKind::NewChapter => return add_chapter(state, proposal, then),
        ProposalKind::RemoveChapter => return remove_chapter(state, tx, proposal, then),
    };
    match edit {
        Some((key, edit)) => ask_edit(state, tx, key, edit, |state, tx, outcome| say(state, tx, outcome, then)),
        None => say(state, tx, Outcome::Stale, then),
    }
}

fn say(state: &mut AppState, tx: &mut Tx, outcome: Outcome, then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome)) {
    let (outcome, reason) = match outcome {
        Outcome::Written { .. } => (ProposalApplyOutcome::Applied, None),
        Outcome::Stale | Outcome::Missing => (ProposalApplyOutcome::Stale, Some(STALE.into())),
        Outcome::Stopped(reason) | Outcome::Refused(reason) => (ProposalApplyOutcome::Refused, Some(reason)),
    };
    if let Some(reason) = reason {
        notify(state, tx, NoticeKind::Error, reason);
    }
    then(state, tx, outcome);
}

fn add_chapter(state: &mut AppState, proposal: &Proposal, then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static) {
    let content = proposal.insert.as_ref().unwrap_or(&proposal.proposed).clone();
    state.call(Request::WriteFile { path: proposal.path.clone(), content, base_hash: None }, |state, tx, result| {
        let outcome = match result {
            Ok(Reply::File(file)) => {
                apply_files(state, tx, vec![file], &[]);
                Outcome::Written { heading: None }
            }
            Ok(_) => Outcome::Refused(NOT_APPLIED.into()),
            Err(error) => Outcome::Refused(reason_of(&error, NOT_APPLIED)),
        };
        say(state, tx, outcome, then);
    });
}

fn remove_chapter(state: &mut AppState, tx: &mut Tx, proposal: &Proposal, then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static) {
    let chapter = state.spec.chapters.iter().find(|chapter| chapter.path == proposal.path && *chapter.content == *proposal.current);
    let Some(chapter) = chapter.cloned() else { return say(state, tx, Outcome::Stale, then) };
    state.call(Request::DeleteFile { path: chapter.path.clone(), base_hash: chapter.hash.clone() }, move |state, tx, result| {
        let outcome = match result {
            Ok(_) => {
                apply_files(state, tx, Vec::new(), std::slice::from_ref(&chapter.path));
                Outcome::Written { heading: None }
            }
            Err(error) => Outcome::Refused(reason_of(&error, NOT_APPLIED)),
        };
        say(state, tx, outcome, then);
    });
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
    state: &mut AppState,
    tx: &mut Tx,
    run_id: &str,
    proposal: &Proposal,
    options: ProposalApplyOptions,
    then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    let (id, key) = (run_id.to_owned(), proposal.key.clone());
    apply_proposal_outcome(state, tx, proposal, options, move |state, tx, outcome| match outcome {
        ProposalApplyOutcome::Applied => {
            decide_proposal(state, tx, &id, &key, Some(ProposalDecision::Accepted), move |state, tx, _| then(state, tx, outcome));
        }
        _ => then(state, tx, outcome),
    });
}

pub fn accept_incoming(
    state: &mut AppState,
    tx: &mut Tx,
    entry_id: &str,
    proposal: &Proposal,
    options: ProposalApplyOptions,
    then: impl FnOnce(&mut AppState, &mut Tx, ProposalApplyOutcome) + 'static,
) {
    let (id, key) = (entry_id.to_owned(), proposal.key.clone());
    apply_proposal_outcome(state, tx, proposal, options, move |state, tx, outcome| match outcome {
        ProposalApplyOutcome::Applied => {
            decide_incoming(state, tx, &id, &key, Some(ProposalDecision::Accepted), move |state, tx, _| then(state, tx, outcome));
        }
        _ => then(state, tx, outcome),
    });
}

pub fn decide_incoming(
    state: &mut AppState,
    _tx: &mut Tx,
    entry_id: &str,
    key: &str,
    decision: Option<ProposalDecision>,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    let read = |reply| if let Reply::Incoming(listing) = reply { Some(listing) } else { None };
    let request = Request::DecideIncoming { id: entry_id.into(), key: key.into(), decision };
    attempt(state, request, NOT_DECIDED, read, |state, tx, listing| {
        let decided = listing.is_some();
        if let Some(listing) = listing {
            apply_incoming(state, listing);
        }
        then(state, tx, decided);
    });
}

pub fn decide_proposal(
    state: &mut AppState,
    _tx: &mut Tx,
    run_id: &str,
    key: &str,
    decision: Option<ProposalDecision>,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    decide_about_run(state, Request::DecideProposal { id: run_id.into(), key: key.into(), decision }, NOT_DECIDED, then);
}
