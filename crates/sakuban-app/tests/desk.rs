use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, Reply, Request, RunsAvailability, RunsBlocker, ServerEvent};
use sakuban_ui::{Inbound, Opening, Ticket};

use super::support::{Bench, Gate, Made, PATIENCE, wait_until, write};
use sakuban_app::desk::Waits;

fn blocked() -> ServerEvent {
    let runs = RunsAvailability { available: false, reason: None, blocker: Some(RunsBlocker::OtherServer) };
    ServerEvent::Git { git: None, runs: Some(runs) }
}

#[test]
fn a_folder_opens_and_answers() {
    let mut bench = Bench::new(Made::default());
    let folder = bench.temp.folder("a");
    bench.desk.open(folder.clone());
    let reply = bench.host();
    assert_eq!((reply.open.as_deref(), reply.opening, reply.problem.as_deref(), reply.notice.as_deref()), (folder.to_str(), Opening(1), None, None));
    assert_eq!(reply.recent().iter().map(|recent| recent.name.as_str()).collect::<Vec<_>>(), ["a"]);
    bench.hear("the connection", |message| matches!(message, Inbound::Connected(true)).then_some(()));
    bench.desk.send(Opening(1), Ticket(7), Request::Runs);
    assert_eq!(bench.answer(Ticket(7)), Ok(Reply::Done));
    assert_eq!(bench.titles.0.lock().unwrap().last(), Some(&(Some("a".into()), 1)));
}

#[test]
fn a_specification_folder_opens_its_project_and_says_so() {
    let mut bench = Bench::new(Made::default());
    let spec = bench.temp.folder("project/spec");
    bench.desk.open(spec.clone());
    let reply = bench.host();
    assert_eq!(reply.open.as_deref(), spec.parent().unwrap().to_str());
    assert_eq!(reply.notice.as_deref(), Some("Opened project: the folder you chose, spec, is its specification folder."));
    assert_eq!(reply.recent().len(), 1);
}

#[test]
fn a_request_is_refused_once_another_folder_is_open() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    let first = bench.open(&a);
    let second = bench.open(&b);
    assert_eq!((first, second), (Opening(1), Opening(2)));
    bench.desk.send(second, Ticket(2), write("kept"));
    assert_eq!(bench.answer(Ticket(2)), Ok(Reply::Done));
    bench.desk.send(first, Ticket(1), write("lost"));
    assert!(matches!(bench.answer(Ticket(1)), Err(ApiError::Refused(_))));
    let logged = bench.made.logged();
    assert!(!logged.iter().any(|line| line.ends_with("lost")) && logged.contains(&"b kept".into()), "{logged:?}");
}

#[test]
fn a_folder_answers_until_the_interface_asks_the_next_one_for_something() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    let (first, second) = (bench.open(&a), bench.open(&b));
    bench.desk.send(first, Ticket(1), write("typed meanwhile"));
    assert_eq!(bench.answer(Ticket(1)), Ok(Reply::Done));
    let shown = |bench: &Bench| bench.titles.0.lock().unwrap().last().and_then(|(name, _)| name.clone());
    assert_eq!(shown(&bench).as_deref(), Some("a"));
    bench.desk.send(second, Ticket(2), Request::Workspace);
    assert_eq!(bench.answer(Ticket(2)), Ok(Reply::Done));
    assert_eq!(shown(&bench).as_deref(), Some("b"));
    let made = bench.made.clone();
    wait_until("a to close", || made.logged().contains(&"a closed".into()).then_some(()));
    assert_eq!(made.logged()[..3], ["a opened", "b opened", "a typed meanwhile"]);
}

#[test]
fn a_folder_nobody_went_on_to_closes_when_a_third_one_opens() {
    let mut bench = Bench::new(Made::default());
    let (a, b, c) = (bench.temp.folder("a"), bench.temp.folder("b"), bench.temp.folder("c"));
    let (first, second, third) = (bench.open(&a), bench.open(&b), bench.open(&c));
    let made = bench.made.clone();
    wait_until("b to close", || made.logged().contains(&"b closed".into()).then_some(()));
    bench.desk.send(second, Ticket(1), Request::Runs);
    assert!(matches!(bench.answer(Ticket(1)), Err(ApiError::Refused(_))));
    bench.desk.send(first, Ticket(2), write("still here"));
    assert_eq!(bench.answer(Ticket(2)), Ok(Reply::Done));
    bench.desk.send(third, Ticket(3), Request::Workspace);
    assert_eq!(bench.answer(Ticket(3)), Ok(Reply::Done));
    wait_until("a to close", || made.logged().contains(&"a closed".into()).then_some(()));
}

#[test]
fn asking_for_the_folder_that_is_still_shown_stays_in_it() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    let first = bench.open(&a);
    bench.open(&b);
    assert_eq!(bench.open(&a), first);
    bench.desk.send(first, Ticket(1), write("still here"));
    assert_eq!(bench.answer(Ticket(1)), Ok(Reply::Done));
    let made = bench.made.clone();
    wait_until("b to close", || made.logged().contains(&"b closed".into()).then_some(()));
    assert_eq!(made.logged().iter().filter(|line| line.as_str() == "a opened").count(), 1);
}

#[test]
fn opening_the_open_folder_changes_nothing() {
    let mut bench = Bench::new(Made::default());
    let a = bench.temp.folder("a");
    assert_eq!((bench.open(&a), bench.open(&a)), (Opening(1), Opening(1)));
    assert_eq!(bench.made.logged(), ["a opened"]);
}

#[test]
fn a_folder_that_cannot_be_opened_leaves_the_open_one_alone() {
    let made = Made { opening: Arc::new(|root| if root.ends_with("bad") { Err("It is broken.".into()) } else { Ok(()) }), ..Made::default() };
    let mut bench = Bench::new(made);
    let (a, bad, file) = (bench.temp.folder("a"), bench.temp.folder("bad"), bench.temp.write("file", ""));
    let opening = bench.open(&a);
    for (path, problem) in [
        (bad, "bad could not be opened. It is broken.".to_owned()),
        (file.clone(), format!("file could not be opened. {} is not a folder.", file.display())),
        (a.join("gone"), format!("gone could not be opened. {} could not be found.", a.join("gone").display())),
    ] {
        bench.desk.open(path);
        let reply = bench.host();
        assert_eq!((reply.open, reply.problem), (None, Some(problem)));
    }
    bench.desk.send(opening, Ticket(1), Request::Runs);
    assert_eq!(bench.answer(Ticket(1)), Ok(Reply::Done));
    assert_eq!(bench.made.logged(), ["a opened", "a other"]);
}

#[test]
fn writes_reach_the_folder_they_were_meant_for_before_it_closes() {
    let gate = Arc::new(Gate::default());
    let slow = gate.clone();
    let made = Made::answering(move |_, request| {
        if matches!(request, Request::WriteFile { content, .. } if content == "one") {
            slow.pass();
        }
        Ok(Reply::Done)
    });
    let mut bench = Bench::new(made);
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    let opening = bench.open(&a);
    bench.desk.send(opening, Ticket(1), write("one"));
    bench.desk.send(opening, Ticket(2), write("two"));
    let next = bench.open(&b);
    bench.desk.send(next, Ticket(3), write("other"));
    assert_eq!(bench.answer(Ticket(3)), Ok(Reply::Done));
    gate.open();
    let made = bench.made.clone();
    wait_until("a to close", || made.logged().contains(&"a closed".into()).then_some(()));
    let of_a = made.logged().into_iter().filter(|line| line.starts_with("a ")).collect::<Vec<_>>();
    assert_eq!(of_a, ["a opened", "a one", "a two", "a closed"]);
}

#[test]
fn a_folder_opens_again_only_after_it_has_closed() {
    let gate = Arc::new(Gate::default());
    let slow = gate.clone();
    let made = Made {
        closing: Arc::new(move |root| {
            if root.ends_with("a") {
                slow.pass()
            }
        }),
        ..Made::default()
    };
    let mut bench = Bench::new(made);
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    bench.open(&a);
    let second = bench.open(&b);
    bench.desk.send(second, Ticket(1), Request::Workspace);
    assert_eq!(bench.answer(Ticket(1)), Ok(Reply::Done));
    bench.desk.open(a.clone());
    thread::sleep(Duration::from_millis(30));
    assert_eq!(bench.made.logged(), ["a opened", "b opened", "b workspace"]);
    gate.open();
    assert_eq!(bench.host().opening, Opening(3));
    let logged = bench.made.logged();
    assert_eq!(logged[3..5], ["a closed", "a opened"]);
}

#[test]
fn every_event_says_which_opening_it_came_from() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    bench.open(&a);
    bench.open(&b);
    let late = bench.made.sinks.lock().unwrap()[0].clone();
    late(ServerEvent::Incoming);
    let opening = bench.hear("the event", |message| if let Inbound::Event { opening, .. } = message { Some(*opening) } else { None });
    assert_eq!(opening, Opening(1));
}

#[test]
fn the_last_folder_is_opened_again_unless_another_was_named() {
    let mut bench = Bench::new(Made::default());
    bench.desk.open_last();
    assert_eq!(bench.host().open, None);
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    bench.open(&a);
    let Bench { desk, temp, .. } = bench;
    drop(desk);

    let gate = Arc::new(Gate::default());
    let slow = gate.clone();
    let made = Made {
        opening: Arc::new(move |root| {
            if root.ends_with("b") {
                slow.pass();
                Ok(())
            } else {
                Ok(())
            }
        }),
        ..Made::default()
    };
    let mut again = Bench::new(made);
    std::fs::copy(temp.path.join("home/desktop.json"), again.temp.path.join("home/desktop.json")).unwrap();
    again.desk.open_last();
    assert_eq!(again.host().open.as_deref(), a.to_str());
    again.desk.open(b.clone());
    again.desk.open_last();
    gate.open();
    assert_eq!(again.host().open.as_deref(), b.to_str());
    assert_eq!(again.made.logged()[..2], ["a opened", "b opened"]);
}

#[test]
fn a_recent_folder_is_opened_by_its_id() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    bench.open(&a);
    bench.open(&b);
    bench.desk.open_recent(a.to_str().unwrap());
    assert_eq!(bench.host().open.as_deref(), a.to_str());
    bench.desk.open_recent("/elsewhere");
    assert_eq!(bench.host().problem.as_deref(), Some("That folder is no longer in the list."));
    bench.desk.clear_recent();
    assert!(bench.host().recent.is_some_and(|recent| recent.is_empty()));
}

#[test]
fn runs_are_taken_over_once_the_other_sakuban_is_gone() {
    let mut bench = Bench::new(Made::default());
    let a = bench.temp.folder("a");
    bench.open(&a);
    let sink = bench.made.sinks.lock().unwrap()[0].clone();
    sink(blocked());
    thread::sleep(Duration::from_millis(60));
    assert_eq!(bench.made.logged(), ["a opened"]);
    bench.made.free.store(true, Ordering::Relaxed);
    let made = bench.made.clone();
    wait_until("the runs to be asked for", || made.logged().contains(&"a workspace".into()).then_some(()));
    sink(ServerEvent::Git { git: None, runs: Some(RunsAvailability { available: true, reason: None, blocker: None }) });
    thread::sleep(Duration::from_millis(40));
    let asked = made.logged().len();
    thread::sleep(Duration::from_millis(60));
    assert_eq!(made.logged().len(), asked);
}

#[test]
fn a_request_that_breaks_is_still_answered() {
    let made = Made::answering(|_, _| std::panic::resume_unwind(Box::new("broken")));
    let mut bench = Bench::new(made);
    let a = bench.temp.folder("a");
    let opening = bench.open(&a);
    bench.desk.send(opening, Ticket(1), Request::Runs);
    assert!(matches!(bench.answer(Ticket(1)), Err(ApiError::Failed(_))));
}

#[test]
fn closing_closes_what_is_open() {
    let mut bench = Bench::new(Made::default());
    let (a, b) = (bench.temp.folder("a"), bench.temp.folder("b"));
    let opening = bench.open(&a);
    bench.desk.send(opening, Ticket(1), write("last"));
    bench.open(&b);
    bench.desk.close();
    let logged = bench.made.logged();
    assert!(["a last", "a closed", "b closed"].iter().all(|line| logged.contains(&(*line).into())), "{logged:?}");
    bench.desk.send(Opening(2), Ticket(9), Request::Runs);
    assert!(matches!(bench.answer(Ticket(9)), Err(ApiError::Refused(_))));
}

fn slow_to(what: &str) -> (Made, Arc<Gate>) {
    let gate = Arc::new(Gate::default());
    let slow = gate.clone();
    let made = match what {
        "open" => Made {
            opening: Arc::new(move |_| {
                slow.pass();
                Ok(())
            }),
            ..Made::default()
        },
        _ => Made { closing: Arc::new(move |_| slow.pass()), ..Made::default() },
    };
    (made, gate)
}

#[test]
fn everyone_who_closes_waits_until_the_folder_has_closed() {
    for what in ["open", "close"] {
        let (made, gate) = slow_to(what);
        let mut bench = Bench::new(made);
        let a = bench.temp.folder("a");
        if what == "open" {
            bench.desk.open(a);
        } else {
            bench.open(&a);
        }
        let (desk, made) = (&bench.desk, &bench.made);
        let (tell, told) = mpsc::channel();
        let close = |tell: mpsc::Sender<Vec<String>>| {
            desk.close();
            tell.send(made.logged()).unwrap();
        };
        thread::scope(|scope| {
            if what == "open" {
                wait_until("the folder to be opening", || gate.is_reached().then_some(()));
            }
            let first = tell.clone();
            scope.spawn(move || close(first));
            wait_until("the folder to be closing", || gate.is_reached().then_some(()));
            thread::sleep(Duration::from_millis(30));
            for _ in 0..2 {
                let another = tell.clone();
                scope.spawn(move || close(another));
            }
            let early = told.recv_timeout(Duration::from_millis(100));
            gate.open();
            assert!(early.is_err(), "a close came back while the folder was slow to {what}: {early:?}");
            for _ in 0..3 {
                assert_eq!(told.recv_timeout(PATIENCE).unwrap(), ["a opened", "a closed"], "slow to {what}");
            }
        });
    }
}

#[test]
fn closing_ends_once_although_a_folder_never_answers() {
    for what in ["open", "close"] {
        let (made, gate) = slow_to(what);
        let closing = Duration::from_secs(1);
        let mut bench = Bench::waiting(made, Waits { look_again: Duration::from_secs(5), closing });
        let a = bench.temp.folder("a");
        if what == "open" {
            bench.desk.open(a);
            wait_until("the folder to be opening", || gate.is_reached().then_some(()));
        } else {
            bench.open(&a);
        }
        let clock = Instant::now();
        thread::scope(|scope| {
            scope.spawn(|| bench.desk.close());
            thread::sleep(Duration::from_millis(700));
            bench.desk.close();
        });
        let both = clock.elapsed();
        bench.desk.close();
        let again = clock.elapsed() - both;
        gate.open();
        assert!(both >= closing && both < closing + Duration::from_millis(600), "slow to {what}: {both:?}");
        assert!(again < Duration::from_millis(500), "slow to {what}: {again:?}");
    }
}

#[test]
fn a_folder_that_breaks_while_it_closes_has_closed() {
    let made = Made { closing: Arc::new(|_| std::panic::resume_unwind(Box::new("broken"))), ..Made::default() };
    let mut bench = Bench::new(made);
    let a = bench.temp.folder("a");
    bench.open(&a);
    let clock = Instant::now();
    bench.desk.close();
    assert!(clock.elapsed() < PATIENCE / 2);
}
