use std::cell::Cell;
use std::rc::Rc;

use sakuban_core::*;
use sakuban_ui::store::{self, ProposalApplyOptions, ProposalApplyOutcome};

use crate::support::*;

const BASE: &str = "# Engine <!-- section:id=\"engine\" -->\n\nOpening.\n\n## Runs <!-- section:id=\"runs\" -->\n\nalpha\nbeta\ngamma\n\n## Agents <!-- section:id=\"agents\" -->\n\nCommand-line tools.\n";
const STALE: &str = "The text this proposal applies to has changed, so it was not applied. The proposal now shows the difference from the new text.";
const SWALLOWS: &str = "Accepting this would swallow or change other sections, usually because of a code fence that is not closed. Edit it in by hand instead.";

fn proposed(base: &str, theirs: &str, mine: &str) -> Vec<Proposal> {
    let files = [ProposalFile { path: "01-doc.md".into(), base: Some(base.into()), proposed: Some(theirs.into()) }];
    list_proposals(&files, &|_| Some(mine.into())).proposals
}

fn the(proposals: Vec<Proposal>, kind: ProposalKind) -> Proposal {
    let mut proposals: Vec<Proposal> = proposals.into_iter().filter(|proposal| proposal.kind == kind).collect();
    assert_eq!(proposals.len(), 1);
    proposals.remove(0)
}

fn apply(desk: &mut Desk, proposal: &Proposal, options: ProposalApplyOptions) -> ProposalApplyOutcome {
    let answer = Rc::new(Cell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| store::apply_proposal_outcome(state, tx, proposal, options, move |_, _, outcome| told.set(Some(outcome))));
    answer.get().expect("nobody was told")
}

fn plainly(desk: &mut Desk, proposal: &Proposal) -> ProposalApplyOutcome {
    apply(desk, proposal, ProposalApplyOptions::default())
}

fn with_consent() -> ProposalApplyOptions {
    ProposalApplyOptions { consent_to_remove_edits: true, ..Default::default() }
}

#[test]
fn a_change_keeps_what_the_author_wrote_on_other_lines_since() {
    let lines = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
    Chance::each(200, |chance| {
        let body = &lines[..chance.between(3, 6)];
        let theirs_at = chance.below(body.len());
        let mine_at = (theirs_at + 1 + chance.below(body.len() - 1)) % body.len();
        let chapter = |changes: &[(usize, &str)]| {
            let mut body = body.to_vec();
            changes.iter().for_each(|(at, line)| body[*at] = line);
            BASE.replace("alpha\nbeta\ngamma", &body.join("\n"))
        };
        let (run, author) = ((theirs_at, "the line the run wrote"), (mine_at, "the line the author wrote"));
        let mine = chapter(&[author]);
        let proposal = the(proposed(&chapter(&[]), &chapter(&[run]), &mine), ProposalKind::Change);
        assert!(proposal.edited);
        let mut desk = Desk::with(&[("01-doc.md", &mine)]);
        assert_eq!(plainly(&mut desk, &proposal), ProposalApplyOutcome::Applied);
        assert_eq!((desk.content("01-doc"), desk.fake.writes().len(), desk.history()), (chapter(&[run, author]), 1, (1, 0)));
    });
}

#[test]
fn lines_changed_on_both_sides_need_a_choice_for_each_part() {
    let mine = BASE.replace("alpha", "alpha of the author").replace("gamma", "gamma of the author");
    let theirs = BASE.replace("alpha", "alpha of the run").replace("gamma", "gamma of the run");
    let proposal = the(proposed(BASE, &theirs, &mine), ProposalKind::Change);
    let mut desk = Desk::with(&[("01-doc.md", &mine)]);
    let choose = |choices: &[MergeChoice]| ProposalApplyOptions { choices: Some(choices.to_vec()), ..Default::default() };
    for options in [ProposalApplyOptions::default(), choose(&[]), choose(&[MergeChoice::Mine]), choose(&[MergeChoice::Mine; 3])] {
        assert_eq!(apply(&mut desk, &proposal, options), ProposalApplyOutcome::Refused);
        assert_eq!(
            desk.said().last(),
            Some(&"Your text and the proposed text change the same lines. Choose what to keep for each overlapping part, then accept again.")
        );
    }
    assert!(desk.fake.writes().is_empty());
    assert_eq!(apply(&mut desk, &proposal, choose(&[MergeChoice::Theirs, MergeChoice::Both])), ProposalApplyOutcome::Applied);
    assert!(desk.content("01-doc").contains("\n\nalpha of the run\nbeta\ngamma of the author\ngamma of the run\n\n## Agents"));
}

#[test]
fn a_change_that_would_swallow_the_sections_after_it_is_refused() {
    let mine = BASE.replace("gamma", "gamma of the author");
    let proposal =
        Proposal { proposed: "## Runs\n\n```\nalpha\nbeta\ngamma".into(), ..the(proposed(BASE, &BASE.replace("alpha", "one"), &mine), ProposalKind::Change) };
    let mut desk = Desk::with(&[("01-doc.md", &mine)]);
    assert_eq!(plainly(&mut desk, &proposal), ProposalApplyOutcome::Refused);
    let theirs = BASE.replace("## Agents", "## Limits <!-- section:id=\"limits\" -->\n\nThree.\n\n## Agents");
    let addition = the(proposed(BASE, &theirs, &mine), ProposalKind::Add);
    let open = Proposal { proposed: "## Limits\n\n```\nThree.".into(), insert: None, ..addition.clone() };
    assert_eq!(plainly(&mut desk, &open), ProposalApplyOutcome::Refused);
    assert_eq!((desk.said(), desk.content("01-doc"), desk.fake.writes().len()), (vec![SWALLOWS, SWALLOWS], mine, 0));
    assert_eq!(plainly(&mut desk, &addition), ProposalApplyOutcome::Applied);
    assert_eq!(desk.state.spec.sections().map(|section| section.id.as_str()).collect::<Vec<_>>(), ["engine", "runs", "limits", "agents"]);
}

#[test]
fn text_the_author_changed_is_removed_only_when_they_agree() {
    let mine = BASE.replace("Command-line tools.", "Command-line tools.\n\nA line the author added.");
    let without = BASE.split("## Agents").next().unwrap();
    let removal = the(proposed(BASE, without, &mine), ProposalKind::Remove);
    let mut desk = Desk::with(&[("01-doc.md", &mine)]);
    assert_eq!(plainly(&mut desk, &removal), ProposalApplyOutcome::Refused);
    assert_eq!(
        (desk.said(), desk.content("01-doc")),
        (vec!["You changed this text after the change was proposed, so accepting would remove those changes too. Accept only if you mean to lose them."], mine)
    );
    assert_eq!(apply(&mut desk, &removal, with_consent()), ProposalApplyOutcome::Applied);
    assert!(desk.state.spec.section("01-doc#agents").is_none());
}

#[test]
fn a_removal_is_made_only_while_the_text_is_the_one_the_author_saw() {
    let without = BASE.split("## Agents").next().unwrap();
    let removal = the(proposed(BASE, without, BASE), ProposalKind::Remove);
    let (mut kept, mut removed) = (0, 0);
    Chance::each(200, |chance| {
        let mut lines: Vec<&str> = BASE.split('\n').collect();
        lines.insert(chance.below(lines.len()), "the line the author wrote");
        let now = lines.join("\n");
        let mut desk = Desk::with(&[("01-doc.md", if chance.yes() { &now } else { BASE })]);
        desk.fake.change_unseen("01-doc.md", &now);
        let live = parse_chapter("01-doc.md", now.as_str().into(), None);
        let section = live.sections.iter().find(|section| section.id == "agents").unwrap();
        let as_seen = subtree_source(&live, section) == removal.current;
        let outcome = plainly(&mut desk, &removal);
        if as_seen {
            removed += 1;
            assert_eq!((outcome, desk.fake.on_disk("01-doc.md")), (ProposalApplyOutcome::Applied, Some(delete_section(&live, section))));
        } else {
            kept += 1;
            assert_eq!((outcome, desk.fake.on_disk("01-doc.md"), desk.said()), (ProposalApplyOutcome::Stale, Some(now), vec![STALE]));
        }
        assert_eq!(desk.fake.on_disk("01-doc.md"), Some(desk.content("01-doc")));
    });
    assert!(kept > 20 && removed > 20);
}

#[test]
fn a_whole_chapter_is_added_or_removed_only_on_the_text_that_was_seen() {
    let whole = |path: &str, base: Option<&str>, theirs: Option<&str>, mine: Option<&str>| {
        let files = [ProposalFile { path: path.into(), base: base.map(Into::into), proposed: theirs.map(Into::into) }];
        list_proposals(&files, &|_| mine.map(Into::into)).proposals.remove(0)
    };
    let mut desk = Desk::with(&[("01-doc.md", BASE), ("02-old.md", "# Old")]);
    let new = whole("03-new.md", None, Some("# New\n"), None);
    assert_eq!((new.kind, plainly(&mut desk, &new)), (ProposalKind::NewChapter, ProposalApplyOutcome::Applied));
    assert_eq!(desk.fake.on_disk("03-new.md").as_deref(), Some("# New\n"));
    assert_eq!(plainly(&mut desk, &new), ProposalApplyOutcome::Refused);

    let old = whole("02-old.md", Some("# Old"), None, Some("# Old"));
    desk.fake.change("02-old.md", "# Old\n\nStill needed.");
    desk.settle();
    assert_eq!((old.kind, plainly(&mut desk, &old)), (ProposalKind::RemoveChapter, ProposalApplyOutcome::Stale));
    let edited = whole("02-old.md", Some("# Old"), None, Some("# Old\n\nStill needed."));
    assert_eq!(plainly(&mut desk, &edited), ProposalApplyOutcome::Refused);
    assert!(desk.fake.on_disk("02-old.md").is_some());
    assert_eq!(apply(&mut desk, &edited, with_consent()), ProposalApplyOutcome::Applied);
    assert!(desk.fake.on_disk("02-old.md").is_none() && desk.state.spec.chapter("02-old").is_none());
}

#[test]
fn only_a_proposal_that_was_applied_is_marked_as_accepted() {
    let change = the(proposed(BASE, &BASE.replace("beta", "beta of the run"), BASE), ProposalKind::Change);
    let entry = IncomingEntry { id: "e1".into(), path: "01-doc.md".into(), base: None, proposed: None, who: String::new(), when: String::new() };
    let fake = || {
        Fake::desktop(&[("01-doc.md", BASE)])
            .with_runs(vec![finished_run("r")])
            .with_incoming(IncomingListing { entries: vec![entry.clone()], ..Default::default() })
    };
    for (from_run, fresh) in [(true, true), (true, false), (false, true), (false, false)] {
        let mut desk = Desk::over(fake());
        if !fresh {
            desk.fake.change_unseen("01-doc.md", &BASE.replace("beta", "beta of the author"));
        }
        let wanted = if fresh { ProposalApplyOutcome::Applied } else { ProposalApplyOutcome::Stale };
        let then = move |_: &mut _, _: &mut _, outcome| assert_eq!(outcome, wanted);
        desk.act(|state, tx| {
            if from_run {
                store::accept_proposal(state, tx, "r", &change, ProposalApplyOptions::default(), then);
            } else {
                store::accept_incoming(state, tx, "e1", &change, ProposalApplyOptions::default(), then);
            }
        });
        let accepted = |decisions: Option<&std::collections::BTreeMap<String, ProposalDecision>>| decisions.and_then(|known| known.get(&change.key).copied());
        let decision = if from_run { accepted(Some(&desk.state.runs[0].proposal_decisions)) } else { accepted(desk.state.incoming_decisions.get("e1")) };
        assert_eq!(decision, fresh.then_some(ProposalDecision::Accepted));
    }
}

#[test]
fn a_decision_can_be_taken_back_and_one_that_was_not_saved_is_said() {
    let mut desk = Desk::over(Fake::desktop(&[("01-doc.md", BASE)]).with_runs(vec![finished_run("r")]));
    let decide = |desk: &mut Desk, decision, saved| {
        desk.act(|state, tx| store::decide_proposal(state, tx, "r", "k", decision, move |_, _, done| assert_eq!(done, saved)));
        desk.act(|state, tx| store::decide_incoming(state, tx, "e1", "k", decision, move |_, _, done| assert_eq!(done, saved)));
        (desk.state.runs[0].proposal_decisions.get("k").copied(), desk.state.incoming_decisions.get("e1").and_then(|known| known.get("k").copied()))
    };
    let declined = Some(ProposalDecision::Declined);
    assert_eq!(decide(&mut desk, declined, true), (declined, declined));
    for _ in 0..2 {
        desk.fake.plan(|_| true, Err(ApiError::Failed(String::new())));
    }
    assert_eq!(decide(&mut desk, None, false), (declined, declined));
    assert_eq!(desk.said(), ["The decision could not be saved", "The decision could not be saved"]);
    assert_eq!(decide(&mut desk, None, true), (None, None));
}

#[test]
fn an_addition_is_made_once_and_only_where_it_was_offered() {
    let limits = "## Limits <!-- section:id=\"limits\" -->\n\nThree.\n\n";
    let with = |added: &str| BASE.replace("## Agents", &format!("{added}## Agents"));
    let addition = the(proposed(BASE, &with(limits), BASE), ProposalKind::Add);
    let without_place = BASE.split("## Agents").next().unwrap().to_owned();
    for seen in [true, false] {
        for (now, outcome) in [
            (with(limits), ProposalApplyOutcome::Applied),
            (with(&limits.replace("Three.", "Four.")), ProposalApplyOutcome::Stale),
            (without_place.clone(), ProposalApplyOutcome::Stale),
        ] {
            let mut desk = Desk::with(&[("01-doc.md", if seen { &now } else { BASE })]);
            desk.fake.change_unseen("01-doc.md", &now);
            assert_eq!(plainly(&mut desk, &addition), outcome);
            assert_eq!((desk.fake.on_disk("01-doc.md"), desk.content("01-doc")), (Some(now.clone()), now));
            assert_eq!(desk.said(), if outcome == ProposalApplyOutcome::Stale { vec![STALE] } else { vec![] });
        }
    }
    let last = the(proposed(BASE, &format!("{BASE}\n## End\n\nLast.\n"), BASE), ProposalKind::Add);
    let mut desk = Desk::with(&[("01-doc.md", BASE)]);
    for _ in 0..2 {
        assert_eq!(plainly(&mut desk, &last), ProposalApplyOutcome::Applied);
    }
    assert_eq!(desk.content("01-doc").matches("## End").count(), 1);
}
