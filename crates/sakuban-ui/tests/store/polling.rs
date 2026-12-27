use sakuban_core::{Request, ServerEvent};
use sakuban_ui::state::NoticeKind;
use sakuban_ui::store;

use crate::support::*;

fn desk() -> Desk {
    Desk::over(Fake::desktop(&[("01-doc.md", "# One")]).with_runs(vec![run("r1"), run("r2")]).with_agents(vec![agent("claude", "Claude Code")]))
}

#[test]
fn asks_for_a_new_picture_only_when_something_visible_changed() {
    let mut desk = desk();
    assert!(!desk.settle());
    let git = desk.state.git.clone();
    desk.act(|state, tx| store::open_run(state, tx, Some("r1")));

    let mut shows = |event: ServerEvent| {
        desk.fake.push(event);
        desk.settle()
    };
    let same_text = || ServerEvent::Files { changed: vec![file("01-doc.md", "# One")], removed: vec!["gone.md".into()], git: git.clone(), runs: None };
    let line = |id: &str, seq| ServerEvent::RunEvent { run_id: id.into(), event: run_event(seq, "line") };
    assert!(!shows(same_text()));
    assert!(!shows(ServerEvent::Git { git: git.clone(), runs: None }));
    assert!(!shows(ServerEvent::Run(Box::new(run("r1")))));
    assert!(!shows(ServerEvent::Incoming));
    assert!(!shows(line("r2", 1)));
    assert!(shows(line("r1", 1)));
    assert!(!shows(line("r1", 1)));
    assert!(shows(ServerEvent::Run(Box::new(finished_run("r1")))));
    assert!(shows(ServerEvent::Git { git: None, runs: None }));
    assert!(shows(ServerEvent::Files { changed: vec![file("01-doc.md", "# Two")], removed: vec![], git: None, runs: None }));
}

#[test]
fn a_connection_that_drops_is_shown_and_reading_again_the_same_workspace_is_not() {
    let mut desk = desk();
    desk.fake.connect(false);
    assert!(desk.settle());
    desk.fake.connect(true);
    assert!(desk.settle());
    store::load_workspace(&mut desk.state, &mut desk.tx);
    assert!(!desk.settle());
    desk.fake.opens("/ws");
    assert!(!desk.settle());
}

#[test]
fn an_answer_a_view_waited_for_is_always_shown() {
    let mut desk = desk();
    desk.state.call(Request::RunContext { id: "r1".into() }, |_, _, _| {});
    assert!(desk.settle());
}

#[test]
fn a_notice_goes_when_its_time_is_over() {
    let mut desk = desk();
    store::notify(&mut desk.state, &mut desk.tx, NoticeKind::Info, "Saved");
    store::notify(&mut desk.state, &mut desk.tx, NoticeKind::Error, "Not saved");
    for (now, changed, left) in [(3.9, false, 2), (4.0, true, 1), (9.9, false, 1), (10.0, true, 0), (11.0, false, 0)] {
        desk.now = now;
        assert_eq!((desk.settle(), desk.state.notices.len()), (changed, left), "at {now}");
    }
}

#[test]
fn a_notice_leaves_a_window_by_itself_and_sooner_when_dismissed() {
    let mut window = Window::with(&[("01-doc.md", "# One")]);
    window.act(|state, tx| store::notify(state, tx, NoticeKind::Info, "Saved"));
    window.wait(2.0);
    window.act(|state, tx| store::notify(state, tx, NoticeKind::Info, "Saved again"));
    let first = window.app.state.notices[0].id;
    window.act(move |state, tx| store::dismiss_notice(state, tx, first));
    assert_eq!(window.app.state.notices.iter().map(|notice| notice.text.as_str()).collect::<Vec<_>>(), ["Saved again"]);
    window.wait(3.0);
    assert_eq!(window.app.state.notices.len(), 1);
    window.wait(2.0);
    assert!(window.app.state.notices.is_empty());
}

#[test]
fn a_long_refusal_stays_as_long_as_it_takes_to_read_and_an_error_never_less_than_ten_seconds() {
    let mut desk = desk();
    let long = "Run the command yourself. ".repeat(15);
    desk.act(|state, tx| {
        store::notify(state, tx, NoticeKind::Error, long.clone());
        store::notify(state, tx, NoticeKind::Error, "Short");
    });
    for (now, left) in [(9.9, 2), (10.0, 1), (25.9, 1), (26.0, 0)] {
        desk.now = now;
        desk.settle();
        assert_eq!(desk.state.notices.len(), left, "at {now}");
    }
}
