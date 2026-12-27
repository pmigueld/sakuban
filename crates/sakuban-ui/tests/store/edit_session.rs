use rune::machine::Seq;
use sakuban_ui::store::edit_session::{EditEffect, EditPhase, Writing};
use sakuban_ui::store::section_draft::{SectionDraft, title_text};
use sakuban_ui::store::{Destination, EditEvent, EditSession, Editing, SaveOutcome};

use crate::support::Walk;

fn draft(title: &str, body: &str) -> SectionDraft {
    SectionDraft { title: title.into(), body: body.into() }
}

fn section(opened: SectionDraft) -> EditSession {
    EditSession::new(Editing::Section { reference: "01-engine#runs".into() }, opened, Seq::new())
}

fn runs() -> EditSession {
    section(draft("Runs", "Every run has a branch."))
}

fn elsewhere() -> Destination {
    Destination::Section { reference: Some("01-engine#worktrees".into()), scroll: false }
}

fn send(session: &mut EditSession, event: EditEvent) -> Vec<EditEffect> {
    session.on(event).into_iter().collect()
}

fn title(text: &str) -> EditEvent {
    EditEvent::Title(text.into())
}

fn body(text: &str) -> EditEvent {
    EditEvent::Body(text.into())
}

fn answer(session: &mut EditSession, outcome: SaveOutcome) -> Vec<EditEffect> {
    let EditPhase::Saving { attempt, .. } = *session.phase() else { panic!("nothing is being saved") };
    send(session, EditEvent::Answered { attempt, outcome })
}

fn refused(reason: &str) -> SaveOutcome {
    SaveOutcome::Refused(Some(reason.into()))
}

fn saves(effects: &[EditEffect]) -> Vec<&SectionDraft> {
    effects.iter().filter_map(|effect| if let EditEffect::Save { draft, .. } = effect { Some(draft) } else { None }).collect()
}

#[test]
fn saves_the_title_and_the_body_as_they_stand_once_however_often_it_is_asked() {
    let mut session = runs();
    assert!(!session.has_unsaved_text());
    send(&mut session, body("New text."));
    assert!(session.has_unsaved_text());
    assert_eq!(saves(&send(&mut session, EditEvent::Save)), [&draft("Runs", "New text.")]);
    assert_eq!(send(&mut session, EditEvent::Save), []);
    assert_eq!(answer(&mut session, SaveOutcome::Saved), [EditEffect::Ended]);
    assert_eq!(*session.phase(), EditPhase::Closed);
}

#[test]
fn closes_without_writing_when_nothing_was_changed() {
    assert_eq!(send(&mut runs(), EditEvent::Save), [EditEffect::Ended]);
    assert_eq!(send(&mut runs(), EditEvent::Escape), [EditEffect::Ended]);
    assert_eq!(send(&mut runs(), EditEvent::Leave(elsewhere())), [EditEffect::Ended, EditEffect::Depart(elsewhere())]);
}

#[test]
fn does_not_take_typing_while_the_save_is_on_its_way() {
    let mut session = runs();
    send(&mut session, body("First edit."));
    send(&mut session, EditEvent::Save);
    send(&mut session, body("Typed over the save."));
    send(&mut session, EditEvent::Escape);
    assert!(session.is_saving());
    assert_eq!(session.draft().body, "First edit.");
}

#[test]
fn stays_open_with_the_text_when_the_save_is_refused_and_says_why_until_the_author_types() {
    let mut session = runs();
    send(&mut session, body("Refused text."));
    send(&mut session, EditEvent::Save);
    assert_eq!(answer(&mut session, refused("This section changed on disk.")), []);
    assert_eq!((session.draft().body.as_str(), session.refusal()), ("Refused text.", Some("This section changed on disk.")));
    assert!(session.has_unsaved_text());
    let mut asked = session.clone();
    send(&mut asked, EditEvent::Escape);
    assert!(asked.asks_to_discard());
    assert_eq!(saves(&send(&mut session, EditEvent::Save)).len(), 1);
    answer(&mut session, SaveOutcome::Refused(None));
    assert_eq!(session.refusal(), Some("Your text is still here."));
    send(&mut session, body("Refused text, mended."));
    assert_eq!((session.phase(), session.refusal()), (&EditPhase::Writing(Writing::Open), None));
}

#[test]
fn an_answer_to_an_older_save_is_not_taken_for_the_newer_one() {
    let mut session = runs();
    send(&mut session, body("One."));
    send(&mut session, EditEvent::Save);
    let EditPhase::Saving { attempt: first, .. } = *session.phase() else { panic!() };
    answer(&mut session, refused("Not now."));
    send(&mut session, EditEvent::Save);
    assert_eq!(send(&mut session, EditEvent::Answered { attempt: first, outcome: SaveOutcome::Saved }), []);
    assert!(session.is_saving());
}

#[test]
fn a_card_with_no_title_is_not_saved_and_says_so_until_the_author_types() {
    let mut session = runs();
    send(&mut session, title("   "));
    assert_eq!(send(&mut session, EditEvent::Save), []);
    assert!(session.wants_a_title());
    send(&mut session, title("Runs"));
    assert!(!session.wants_a_title());

    let mut card = EditSession::new(Editing::FirstCard, SectionDraft::default(), Seq::new());
    send(&mut card, body("Text with no title above it."));
    assert_eq!(send(&mut card, EditEvent::Leave(elsewhere())), []);
    assert!(card.wants_a_title());

    let mut raw = EditSession::new(Editing::Chapter { key: "01".into(), base_hash: String::new() }, draft("", "Text"), Seq::new());
    send(&mut raw, body(""));
    assert_eq!(saves(&send(&mut raw, EditEvent::Save)).len(), 1);
}

#[test]
fn asks_once_before_changed_text_is_discarded() {
    for ask in [EditEvent::Escape, EditEvent::Discard] {
        let mut session = runs();
        send(&mut session, body("An hour of writing."));
        assert_eq!(send(&mut session, ask.clone()), []);
        assert!(session.asks_to_discard());
        send(&mut session, EditEvent::Keep);
        assert_eq!(*session.phase(), EditPhase::Writing(Writing::Open));
        send(&mut session, ask.clone());
        send(&mut session, body("Kept, and more."));
        assert_eq!((session.phase(), session.draft().body.as_str()), (&EditPhase::Writing(Writing::Open), "Kept, and more."));
        send(&mut session, ask.clone());
        assert_eq!(send(&mut session, ask), [EditEffect::Ended]);
        assert!(!session.has_unsaved_text());
    }
}

#[test]
fn closes_at_once_when_told_to_whatever_it_was_doing_and_goes_nowhere() {
    let mut session = runs();
    send(&mut session, body("Gone with its section."));
    send(&mut session, EditEvent::Leave(elsewhere()));
    assert_eq!(send(&mut session, EditEvent::Close), [EditEffect::Ended]);
    assert_eq!(send(&mut session, EditEvent::Save), []);
}

#[test]
fn leaving_saves_first_and_goes_to_the_last_place_asked_for_once_the_text_has_landed() {
    let mut session = runs();
    let later = Destination::Edit { reference: "01-engine#agents".into() };
    send(&mut session, body("Text worth keeping."));
    assert_eq!(saves(&send(&mut session, EditEvent::Leave(elsewhere()))), [&draft("Runs", "Text worth keeping.")]);
    assert_eq!(send(&mut session, EditEvent::Leave(later.clone())), []);
    assert_eq!(answer(&mut session, SaveOutcome::Saved), [EditEffect::Ended, EditEffect::Depart(later)]);
}

#[test]
fn a_refused_save_forgets_where_the_author_was_going() {
    let mut session = runs();
    send(&mut session, body("Text the file would not take."));
    send(&mut session, EditEvent::Leave(elsewhere()));
    assert_eq!(answer(&mut session, refused("No.")), []);
    send(&mut session, EditEvent::Save);
    assert_eq!(answer(&mut session, SaveOutcome::Saved), [EditEffect::Ended]);
}

fn changed(session: &EditSession) -> bool {
    *session.draft() != draft("a", "b")
}

#[test]
fn no_way_through_an_edit_loses_text_or_gets_stuck() {
    let events = |session: &EditSession| {
        let mut events = vec![
            title(""),
            title("x"),
            title("a"),
            title("<!-- hidden -->"),
            body(""),
            body("x"),
            body("b"),
            EditEvent::Save,
            EditEvent::Leave(elsewhere()),
            EditEvent::Leave(Destination::Rest),
            EditEvent::Escape,
            EditEvent::Discard,
            EditEvent::Keep,
            EditEvent::Close,
            EditEvent::SaveAsChapter,
        ];
        if let EditPhase::Saving { attempt, .. } = *session.phase() {
            events.extend(
                [SaveOutcome::Saved, refused("The file changed on disk"), SaveOutcome::Refused(None)].map(|outcome| EditEvent::Answered { attempt, outcome }),
            );
        }
        events
    };
    let name = |session: &EditSession| {
        let phase = match session.phase() {
            EditPhase::Saving { destination, .. } => format!("saving {destination:?}"),
            phase => format!("{phase:?}"),
        };
        format!("{phase} {:?}", session.draft())
    };
    let walk = Walk::from(section(draft("a", "b")), events, send, name);
    assert!(walk.always_reaches(|session| *session.phase() == EditPhase::Closed));
    for session in &walk.states {
        assert_eq!(session.has_unsaved_text(), *session.phase() != EditPhase::Closed && changed(session));
        assert!(!session.wants_a_title() || title_text(&session.draft().title).is_empty());
    }
    let mut kept = 0;
    walk.each(|from, event, effects, to| {
        let closes = *to.phase() == EditPhase::Closed && *from.phase() != EditPhase::Closed;
        assert_eq!(effects.contains(&EditEffect::Ended), closes);
        if closes && changed(from) {
            assert!(*event == EditEvent::Close || from.is_saving() || from.asks_to_discard(), "{event:?} lost the text");
        }
        assert_eq!(!saves(effects).is_empty(), to.is_saving() && !from.is_saving());
        if to.is_saving() && !from.is_saving() {
            assert!(changed(to) || *event == EditEvent::SaveAsChapter);
        }
        if !matches!(event, EditEvent::Title(_) | EditEvent::Body(_)) || from.is_saving() {
            assert_eq!(from.draft(), to.draft());
        }
        if to.refusal().is_some() {
            assert!(from.is_saving() || from.refusal() == to.refusal());
        }
        if *event == EditEvent::Keep && from.asks_to_discard() {
            kept += 1;
            assert_eq!(*to.phase(), EditPhase::Writing(Writing::Open));
        }
        if let (EditEvent::Escape | EditEvent::Discard, EditPhase::Writing(writing)) = (event, from.phase()) {
            let sure = *writing == Writing::ConfirmingDiscard || !changed(from);
            assert_eq!((closes, to.asks_to_discard()), (sure, !sure));
        }
    });
    assert!(kept > 0);
}
