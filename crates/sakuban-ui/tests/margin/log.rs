use super::*;
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, Reply, Request, RunEvent, RunStatus, ServerEvent};
use sakuban_ui::margin::{Line, merge_log, pieces};

use crate::support::{Chance, run_event};

fn line(seq: u64) -> RunEvent {
    run_event(seq, &format!("line {seq}"))
}

fn arrive(w: &mut Window, id: &str, event: RunEvent) {
    w.fake.push(ServerEvent::RunEvent { run_id: id.into(), event });
    w.settle();
}

fn logged(events: Vec<RunEvent>, run: Run) -> Window {
    let id = run.id.clone();
    let mut w = holding(vec![run]);
    w.fake.plan(|r| matches!(r, Request::RunEvents { .. }), Ok(Reply::Events(events)));
    w.act(|s, t| store::open_run(s, t, Some(&id)));
    w
}

#[test]
fn merging_is_a_map_and_a_sort_whatever_arrives() {
    Chance::each(300, |chance| {
        let some = |chance: &mut Chance| (0..20).filter(|_| chance.below(3) > 0).map(line).collect::<Vec<_>>();
        let (stored, live) = (some(chance), some(chance));
        let merged: Vec<u64> = merge_log(&stored, &live)
            .into_iter()
            .map(|at| match at {
                Line::Stored(at) => stored[at].seq,
                Line::Live(at) => live[at].seq,
            })
            .collect();
        let wanted: std::collections::BTreeSet<u64> = stored.iter().chain(&live).map(|e| e.seq).collect();
        assert_eq!(merged, wanted.into_iter().collect::<Vec<_>>());
    });
}

#[test]
fn pieces_lose_nothing_and_stay_small() {
    for body in ["", "a", "é".repeat(4000).as_str(), "one\ntwo\n\nthree\n".repeat(400).as_str(), "\n".repeat(5000).as_str()] {
        let cut = pieces(body, 1500);
        assert_eq!(cut.iter().map(|at| &body[at.clone()]).collect::<String>(), body);
        assert!(cut.iter().all(|at| !at.is_empty() && at.len() <= 1500));
    }
}

#[test]
fn live_lines_join_the_stored_ones_and_a_reconnection_fills_the_gap() {
    let mut w = logged(vec![line(1)], going("a"));
    assert!(says(&w, "line 1"));
    arrive(&mut w, "a", line(3));
    assert!(says(&w, "line 3") && !says(&w, "line 2"));
    w.fake.plan(|r| matches!(r, Request::RunEvents { .. }), Ok(Reply::Events(vec![line(1), line(2), line(3)])));
    w.act(|s, _| s.runs_read += 1);
    assert_eq!(seen(&w).iter().filter(|seen| seen.name.contains("line 2") || seen.value.contains("line 2")).count(), 1);
    assert_eq!(w.app.duplicate_keys(), []);
}

#[test]
fn a_finished_run_keeps_its_tail_until_the_last_read_replaces_it() {
    let mut w = logged(Vec::new(), going("a"));
    arrive(&mut w, "a", run_event(2, "Last live line"));
    w.fake.hold(|r| matches!(r, Request::RunEvents { .. }));
    w.fake.push(ServerEvent::Run(Box::new(ended("a"))));
    w.settle();
    assert!(w.app.state.live_events.is_empty());
    assert!(says(&w, "Last live line"));
    w.fake.release_with(0, Ok(Reply::Events(vec![run_event(2, "Final stored line")])));
    w.settle();
    assert!(says(&w, "Final stored line") && !says(&w, "Last live line"));
}

#[test]
fn a_read_that_fails_is_said_above_the_lines_that_were_read() {
    let mut w = logged(vec![run_event(1, "Still readable")], going("a"));
    w.fake.plan(|r| matches!(r, Request::RunEvents { .. }), Err(ApiError::Failed("Storage offline".into())));
    w.act(|s, _| s.runs_read += 1);
    assert!(says(&w, "The log could not be read: Storage offline") && says(&w, "Still readable"));
}

#[test]
fn a_silent_run_says_so() {
    let mut w = logged(Vec::new(), ended("a"));
    w.click("detail-tabs-3");
    assert!(says(&w, "The agent produced no output."));
}

fn mounted(w: &Window) -> Vec<u64> {
    w.app.elements().into_iter().filter_map(|element| element.key?.strip_prefix("event-")?.parse().ok()).collect()
}

fn wheel(w: &mut Window, by: f32) {
    w.app.wheel(1300., 600., by);
    for _ in 0..40 {
        w.wait(1. / 60.);
    }
}

#[test]
fn the_end_is_followed_until_the_reader_scrolls_up_and_again_once_they_return() {
    let mut w = logged((0..400).map(line).collect(), going("a"));
    w.wait(0.1);
    assert!(mounted(&w).contains(&399), "{:?}", mounted(&w));
    arrive(&mut w, "a", line(400));
    w.wait(0.1);
    assert!(top(&w, "event-400") < 900.);
    wheel(&mut w, 300.);
    let (at, held) = (mounted(&w), top(&w, "event-390"));
    for seq in 401..440 {
        arrive(&mut w, "a", line(seq));
    }
    w.wait(0.1);
    assert!((top(&w, "event-390") - held).abs() < 1., "{at:?}");
    wheel(&mut w, -100_000.);
    arrive(&mut w, "a", line(440));
    w.wait(0.1);
    assert!(top(&w, "event-440") < 900.);
}

#[test]
fn a_huge_log_mounts_a_window_and_a_huge_line_is_cut_and_can_be_copied() {
    let mut events: Vec<_> = (0..20_000).map(line).collect();
    events.last_mut().unwrap().text = "y".repeat(1 << 20);
    let mut w = logged(events, going("a"));
    w.wait(0.1);
    assert!(!mounted(&w).is_empty() && mounted(&w).len() < 150, "{}", mounted(&w).len());
    let clipboard = rune::clipboard::memory();
    w.app.use_clipboard(&clipboard);
    w.click("log-copy-19999");
    assert_eq!(clipboard.text().unwrap().len(), 1 << 20);
    let mut slowest = Duration::ZERO;
    for seq in 20_000..20_060 {
        w.fake.push(ServerEvent::RunEvent { run_id: "a".into(), event: line(seq) });
        let from = Instant::now();
        w.settle();
        slowest = slowest.max(from.elapsed());
    }
    println!("slowest frame with a new line: {slowest:?}");
    assert!(slowest < Duration::from_millis(250), "{slowest:?}");
}

#[test]
fn a_huge_summary_context_and_output_do_not_hold_a_frame() {
    let huge = "x".repeat(1 << 20);
    let mut run = ended("a");
    run.outcome.as_mut().unwrap().summary = Some(huge.clone());
    let mut check = crate::support::script(Some("2026-11-14T01:06:00.000Z"), false);
    check.output_tail = "word ".repeat(200_000);
    run.check = Some(check);
    let mut w = holding(vec![run]);
    w.fake.plan(|r| matches!(r, Request::RunContext { .. }), Ok(Reply::Context(huge)));
    let mut timed = |name: &str, act: &mut dyn FnMut(&mut Window)| {
        let from = Instant::now();
        act(&mut w);
        println!("{name}: {:?}", from.elapsed());
        assert!(from.elapsed() < Duration::from_millis(1500), "{name}");
    };
    timed("summary", &mut |w| w.act(|s, t| store::open_run(s, t, Some("a"))));
    timed("next page", &mut |w| w.click("summary-next"));
    timed("still frame", &mut |w| w.act(|_, _| {}));
    timed("context", &mut |w| w.click("detail-tabs-4"));
    timed("context again", &mut |w| w.act(|_, _| {}));
    timed("output", &mut |w| w.click("detail-output-Check"));
    timed("output again", &mut |w| w.act(|_, _| {}));
}

#[test]
fn an_unrelated_run_does_not_redraw_a_finished_one() {
    let mut w = holding(vec![ended("a"), going("b")]);
    w.act(|s, t| store::open_run(s, t, Some("a")));
    edit(&mut w, "b", |run| run.status = RunStatus::Succeeded);
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunEvents { .. })), 0);
}
