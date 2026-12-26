use std::collections::BTreeSet;
use std::rc::Rc;

use sakuban_core::{MergeChoice, Proposal, ProposalKind};
use sakuban_ui::margin::{Launch, LaunchEvent, ReviewEffect, ReviewEvent, ReviewPhase, Work, WorkEvent};
use sakuban_ui::store::ProposalApplyOutcome as Outcome;

use crate::support::Chance;

#[test]
fn a_launch_is_idle_or_starting_and_always_ends() {
    assert_eq!(Launch::Idle.on(LaunchEvent::Start), Launch::Starting);
    assert_eq!(Launch::Starting.on(LaunchEvent::Start), Launch::Starting);
    assert_eq!(Launch::Starting.on(LaunchEvent::Finished), Launch::Idle);
    assert_eq!(Launch::Idle.on(LaunchEvent::Finished), Launch::Idle);
}

#[test]
fn work_on_a_run_is_one_thing_at_a_time() {
    use Work::*;
    use WorkEvent::*;
    let phases = [Idle, BringingOut, BringOutFailed, Applying];
    for from in phases {
        assert_eq!(from.on(Reset), Idle);
        for event in [BringOut, Apply, Answered(true), Answered(false)] {
            let to = from.on(event);
            if to == BringOutFailed && from != BringOutFailed {
                assert_eq!((from, event), (BringingOut, Answered(false)));
            }
            if matches!(from, BringingOut | Applying) && matches!(event, BringOut | Apply) {
                assert_eq!(to, from);
            }
        }
    }
    assert_eq!(BringOutFailed.on(BringOut), BringingOut);
    assert_eq!(Applying.on(Answered(false)), Idle);
}

fn proposal(current: &str) -> Rc<Proposal> {
    Rc::new(Proposal {
        key: "k".into(),
        kind: ProposalKind::Change,
        path: "a.md".into(),
        section_id: None,
        title: "A".into(),
        base: "base".into(),
        current: current.into(),
        proposed: "new".into(),
        insert: None,
        before_id: None,
        edited: true,
    })
}

fn any_event(chance: &mut Chance) -> ReviewEvent {
    let choices = [MergeChoice::Mine, MergeChoice::Theirs, MergeChoice::Both];
    match chance.below(13) {
        0..=2 => ReviewEvent::Accept { proposal: proposal("one"), parts: chance.below(3) },
        3..=5 => ReviewEvent::Choose(chance.below(3), choices[chance.below(3)]),
        6 => ReviewEvent::Apply,
        7 => ReviewEvent::Back,
        8 => ReviewEvent::Decline,
        9 => ReviewEvent::Applied([Outcome::Applied, Outcome::Stale, Outcome::Refused][chance.below(3)]),
        10 => ReviewEvent::DeclineSaved(chance.below(2) == 0),
        11 => ReviewEvent::Refresh(proposal(["one", "two"][chance.below(2)])),
        _ => ReviewEvent::Review,
    }
}

#[test]
fn a_review_keeps_its_rules_on_every_walk_and_reaches_every_phase() {
    use ReviewPhase::*;
    let mut reached = BTreeSet::new();
    Chance::each(500, |chance| {
        let mut phase = ReviewPhase::default();
        for _ in 0..30 {
            let (before, event) = (phase.clone(), any_event(chance));
            let effect = phase.on(event.clone());
            reached.insert(format!("{phase:?}").split([' ', '{']).next().unwrap().to_owned());
            match &effect {
                Some(ReviewEffect::Accept(None)) => assert!(before == Reviewing && matches!(event, ReviewEvent::Accept { parts: 0, .. })),
                Some(ReviewEffect::Accept(Some(sent))) => {
                    assert!(matches!(&before, Choosing { choices, .. } if choices.iter().copied().collect::<Option<Vec<_>>>().as_ref() == Some(sent)));
                }
                Some(ReviewEffect::Decline) => assert_eq!((before.clone(), phase.clone()), (Reviewing, Declining)),
                None => {}
            }
            assert_eq!(phase == Applying && before != Applying, matches!(effect, Some(ReviewEffect::Accept(_))));
            if phase != before {
                match phase {
                    Done => assert!(before == Applying && matches!(event, ReviewEvent::Applied(Outcome::Applied))),
                    Declined => assert_eq!(before, Declining),
                    Refused => assert!(matches!(before, Applying | Declining)),
                    Stale => assert!(matches!(event, ReviewEvent::Refresh(_) | ReviewEvent::Applied(Outcome::Stale))),
                    _ => {}
                }
            }
        }
    });
    let every = ["Applying", "Choosing", "Declined", "Declining", "Done", "Refused", "Reviewing", "Stale"];
    assert_eq!(reached.iter().map(String::as_str).collect::<Vec<_>>(), every);
}

#[test]
fn a_refresh_makes_only_open_choices_stale_and_only_when_the_text_changed() {
    let mut phase = ReviewPhase::default();
    phase.on(ReviewEvent::Refresh(proposal("two")));
    assert_eq!(phase, ReviewPhase::Reviewing);
    phase.on(ReviewEvent::Accept { proposal: proposal("one"), parts: 1 });
    phase.on(ReviewEvent::Refresh(proposal("one")));
    assert!(matches!(phase, ReviewPhase::Choosing { .. }));
    phase.on(ReviewEvent::Refresh(proposal("two")));
    assert_eq!(phase, ReviewPhase::Stale);
}
