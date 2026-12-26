use super::*;
use sakuban_core::{ApiError, ProposalDecision, ProposalFile, Reply, Request};

use crate::support::file;

const BASE: &str = "# Engine <!-- section:id=\"engine\" -->\n\nWhat runs.\n\n## Runs <!-- section:id=\"runs\" -->\n\nA run is one model.\nA run keeps a branch.\nA run reports when done.\nA run starts fast.\nIt ends cleanly.\n\n## Agents <!-- section:id=\"agents\" -->\n\nCommand-line tools.\n\n## Old idea <!-- section:id=\"old-idea\" -->\n\nTo be dropped.\n";
const ENGINE: &str = "03-engine.md";

fn theirs() -> String {
    BASE.replace("A run is one model.", "Run one.").replace("A run starts fast.", "Run two.")
}

fn mine() -> String {
    BASE.replace("A run is one model.", "Mine one.").replace("A run starts fast.", "Mine two.")
}

fn dropped() -> String {
    BASE.replace("## Old idea <!-- section:id=\"old-idea\" -->\n\nTo be dropped.\n", "")
}

fn offered(now: &str, proposed: &str) -> Window {
    let fake = Fake::desktop(&[(PATH, TEXT), (ENGINE, now)]).with_runs(vec![ended("a")]);
    fake.plan(
        |r| matches!(r, Request::RunProposals { .. }),
        Ok(Reply::Proposals(vec![ProposalFile { path: ENGINE.into(), base: Some(BASE.into()), proposed: Some(proposed.into()) }])),
    );
    let mut w = opened(fake);
    w.act(|s, _| s.run_mode = RunMode::Execute);
    w.act(|s, t| store::open_run(s, t, Some("a")));
    w.click("detail-tabs-2");
    w
}

fn disk(w: &Window) -> String {
    w.fake.on_disk(ENGINE).unwrap()
}

fn decision(w: &Window, id: &str) -> Option<ProposalDecision> {
    w.app.state.runs[0].proposal_decisions.get(&format!("{ENGINE}#{id}")).copied()
}

fn noticed(w: &Window) -> String {
    w.app.state.notices.iter().map(|notice| notice.text.as_str()).collect::<Vec<_>>().join(" ")
}

fn confirm(w: &mut Window) {
    w.app.key(rune::KeyEvent::from(rune::Key::Tab));
    let button = seen(w).into_iter().find(|seen| seen.role == "button" && seen.name == "Remove it" && !seen.key.starts_with("proposal")).unwrap().key;
    w.click(&button);
}

#[test]
fn each_edit_is_offered_on_its_own_and_only_the_accepted_one_is_written() {
    let mut w = offered(BASE, &dropped().replace("one model.", "one model, one slice.").replace("Command-line tools.", "Tools."));
    assert!(shows(&w, "proposal-2") && !shows(&w, "proposal-3"));
    press(&mut w, "proposal-accept-0");
    assert_eq!(disk(&w), BASE.replace("one model.", "one model, one slice."));
    assert_eq!((decision(&w, "runs"), decision(&w, "agents")), (Some(ProposalDecision::Accepted), None));
    press(&mut w, "proposal-accept-0");
    press(&mut w, "proposal-accept-0");
    confirm(&mut w);
    assert!(says(&w, "3 proposals accepted."));
}

#[test]
fn a_declined_proposal_leaves_the_text_and_can_be_reconsidered() {
    let mut w = offered(BASE, &theirs());
    w.fake.hold(|r| matches!(r, Request::DecideProposal { .. }));
    press(&mut w, "proposal-decline-0");
    assert!(says(&w, "Declining…") && !shows(&w, "proposal-decline-0"));
    w.fake.stop_holding();
    w.settle();
    assert!(!shows(&w, "proposal-0") && disk(&w) == BASE);
    press(&mut w, "proposals-a-declined-toggle");
    press(&mut w, "proposal-reconsider-0");
    assert!(shows(&w, "proposal-accept-0"));
}

#[test]
fn a_decline_that_cannot_be_saved_stays_and_can_be_tried_again() {
    let mut w = offered(BASE, &theirs());
    w.fake.plan(|r| matches!(r, Request::DecideProposal { .. }), Err(ApiError::Failed("The decision could not be saved".into())));
    press(&mut w, "proposal-decline-0");
    assert!(says(&w, "That did not go through.") && !says(&w, "Declined."));
    assert!(noticed(&w).contains("The decision could not be saved"));
    press(&mut w, "proposal-review-0");
    press(&mut w, "proposal-decline-0");
    assert!(!shows(&w, "proposal-0"));
}

#[test]
fn overlapping_parts_are_applied_only_once_each_has_a_choice() {
    let mut w = offered(&mine(), &theirs());
    assert!(says(&w, "Overlapping part 1 of 2") && says(&w, "Mine one.") && says(&w, "Run one.") && says(&w, "Choose what to keep"));
    assert!(!shows(&w, "proposal-choose-0-mine-0"));
    press(&mut w, "proposal-accept-0");
    assert!(is(&w, "proposal-apply-0", "disabled"));
    press(&mut w, "proposal-choose-0-mine-0");
    assert!(is(&w, "proposal-apply-0", "disabled"));
    press(&mut w, "proposal-choose-1-both-0");
    press(&mut w, "proposal-apply-0");
    assert_eq!(disk(&w), mine().replace("Mine two.", "Mine two.\nRun two."));
    assert_eq!(decision(&w, "runs"), Some(ProposalDecision::Accepted));
}

#[test]
fn choosing_can_be_left_without_a_trace() {
    let mut w = offered(&mine(), &theirs());
    press(&mut w, "proposal-accept-0");
    press(&mut w, "proposal-choose-1-theirs-0");
    press(&mut w, "proposal-back-0");
    assert!(shows(&w, "proposal-accept-0"));
    assert!(w.fake.writes().is_empty());
}

#[test]
fn text_that_changes_while_choosing_ends_the_choice() {
    let mut w = offered(&mine(), &theirs());
    press(&mut w, "proposal-accept-0");
    press(&mut w, "proposal-choose-0-mine-0");
    w.fake.change(ENGINE, &mine().replace("It ends cleanly.", "It ends, the author adds."));
    w.settle();
    assert!(says(&w, "The text changed while you were deciding, so nothing was applied."));
    assert!(w.fake.writes().is_empty());
    press(&mut w, "proposal-review-0");
    assert!(shows(&w, "proposal-accept-0") && says(&w, "It ends, the author adds."));
}

#[test]
fn text_that_changes_under_the_write_does_not_leave_the_card_stuck() {
    let mut w = offered(&mine(), &theirs());
    press(&mut w, "proposal-accept-0");
    press(&mut w, "proposal-choose-0-mine-0");
    press(&mut w, "proposal-choose-1-theirs-0");
    w.fake.change_unseen(ENGINE, BASE);
    w.fake.plan(|r| matches!(r, Request::WriteFile { .. }), Err(ApiError::Conflict { file: Some(file(ENGINE, BASE)) }));
    press(&mut w, "proposal-apply-0");
    press(&mut w, "proposal-review-0");
    assert!(!says(&w, "Overlapping part"));
    press(&mut w, "proposal-accept-0");
    assert_eq!(disk(&w), theirs());
}

#[test]
fn edits_that_do_not_overlap_are_kept_and_the_result_is_shown() {
    let mut w = offered(&mine(), &BASE.replace("It ends cleanly.", "It ends cleanly, and adds a line."));
    assert!(says(&w, "You have changed this text since the run started. Your changes are kept") && !says(&w, "Overlapping part"));
    press(&mut w, "proposal-accept-0");
    assert_eq!(disk(&w), mine().replace("It ends cleanly.", "It ends cleanly, and adds a line."));
}

#[test]
fn a_removal_asks_first_and_names_the_edits_it_takes_along() {
    let edited = BASE.replace("To be dropped.", "To be dropped, but noted.");
    let mut w = offered(&edited, &dropped());
    press(&mut w, "proposal-accept-0");
    assert!(says(&w, "along with the changes you made since the run started"));
    assert!(w.fake.writes().is_empty());
    confirm(&mut w);
    assert!(!disk(&w).contains("old-idea") && disk(&w).contains("Command-line tools."));
}

#[test]
fn a_removal_is_dropped_when_the_chapter_changed_under_the_question() {
    let grown = BASE.replace("To be dropped.", "To be dropped.\n\n### Kept after all\n\nNot seen yet.");
    let mut w = offered(BASE, &dropped());
    press(&mut w, "proposal-accept-0");
    w.fake.change(ENGINE, &grown);
    w.settle();
    confirm(&mut w);
    assert!(noticed(&w).contains("03-engine.md changed while the question was open"));
    assert!(disk(&w) == grown && decision(&w, "old-idea").is_none());
}

#[test]
fn reading_mode_shows_both_texts_and_nothing_to_press() {
    let mut w = offered(&mine(), &theirs());
    w.act(|s, _| s.read_only = true);
    assert!(says(&w, "Overlapping part 2 of 2"));
    for key in ["proposal-accept-0", "proposal-decline-0", "proposal-choose-0-mine-0"] {
        assert!(!shows(&w, key), "{key}");
    }
}

#[test]
fn a_deleted_line_and_a_blank_one_are_told_apart() {
    let w = offered(&BASE.replace("A run is one model.", ""), &BASE.replace("A run is one model.\n", ""));
    assert!(says(&w, "A blank line") && says(&w, "Deleted"));
}

#[test]
fn what_cannot_be_taken_by_section_is_named() {
    let w = offered(BASE, &format!("Opening words.\n\n{BASE}"));
    assert!(says(&w, "Some changes cannot be taken a section at a time") && says(&w, ENGINE));
}

#[test]
fn a_run_that_proposes_what_is_already_written_says_so() {
    let w = offered(&theirs(), &theirs());
    assert!(says(&w, "Your specification already says everything this run proposed."));
}
