use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use sakuban_app::workers::{Lane, MOST, Workers};
use sakuban_core::Request;

use super::support::{Gate, PATIENCE, wait_until, write};

#[test]
fn a_save_is_never_held_up_by_slow_requests() {
    let (workers, gate, (tell, told)) = (Workers::default(), Arc::new(Gate::default()), mpsc::channel());
    for _ in 0..MOST * 3 {
        let gate = gate.clone();
        workers.send(Lane::Free, move || gate.pass());
    }
    workers.send(Lane::Files, move || tell.send(()).unwrap());
    told.recv_timeout(PATIENCE).unwrap();
    gate.open();
}

#[test]
fn saves_keep_their_order_and_later_requests_see_them() {
    let (workers, seen) = (Workers::default(), Arc::new(Mutex::new(Vec::new())));
    let (tell, told) = mpsc::channel();
    for number in 0..200 {
        let written = seen.clone();
        workers.send(Lane::Files, move || {
            if number % 40 == 0 {
                thread::sleep(Duration::from_millis(2));
            }
            written.lock().unwrap().push(number);
        });
        let (seen, tell) = (seen.clone(), tell.clone());
        workers.send(Lane::Free, move || tell.send(seen.lock().unwrap().len() > number).unwrap());
    }
    for _ in 0..200 {
        assert!(told.recv_timeout(PATIENCE).unwrap());
    }
    assert_eq!(*seen.lock().unwrap(), (0..200).collect::<Vec<_>>());
}

#[test]
fn closing_finishes_what_is_being_written_and_leaves_the_rest() {
    let (workers, gate, seen) = (Arc::new(Workers::default()), Arc::new(Gate::default()), Arc::new(Mutex::new(Vec::new())));
    let first = gate.clone();
    workers.send(Lane::Files, move || first.pass());
    for (lane, name) in [(Lane::Files, "file"), (Lane::Free, "read"), (Lane::Records, "record")] {
        let seen = seen.clone();
        workers.send(lane, move || seen.lock().unwrap().push(name));
    }
    assert!(!workers.finish_writing(Some(Duration::from_millis(5))));
    let closing = {
        let workers = workers.clone();
        thread::spawn(move || workers.close())
    };
    wait_until("the workers to close", || (!workers.send(Lane::Free, || {})).then_some(()));
    gate.open();
    closing.join().unwrap();
    assert_eq!(*seen.lock().unwrap(), ["file", "record"]);
    assert!(!workers.send(Lane::Files, || {}));
}

#[test]
fn a_request_that_breaks_does_not_stop_the_others() {
    let (workers, (tell, told)) = (Workers::default(), mpsc::channel());
    workers.send(Lane::Files, || std::panic::resume_unwind(Box::new("broken")));
    workers.send(Lane::Files, move || tell.send(()).unwrap());
    told.recv_timeout(PATIENCE).unwrap();
}

#[test]
fn only_writes_wait_for_each_other() {
    assert_eq!(Lane::of(&write("")), Lane::Files);
    assert_eq!(Lane::of(&Request::DeleteFile { path: String::new(), base_hash: String::new() }), Lane::Files);
    assert_eq!(Lane::of(&Request::SetVerdict { id: String::new(), verdict: None }), Lane::Records);
    assert_eq!(Lane::of(&Request::Workspace), Lane::Free);
    assert_eq!(Lane::of(&Request::Checkpoint { message: String::new() }), Lane::Free);
}
