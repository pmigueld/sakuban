use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use sakuban_core::{RunStatus, ServerEvent};
use sakuban_engine::runs::processes::exists;
use serde_json::json;

use super::bench::{Bench, Host, shell, target, wait_until};

const PROMPT: Duration = Duration::from_millis(700);

#[test]
fn what_an_agent_says_arrives_within_a_fraction_of_a_second_even_after_a_silence() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.one("talk");
    let mut slowest = Duration::ZERO;
    for round in 0..6 {
        std::thread::sleep(Duration::from_millis(150 * round));
        bench.allow(&format!("say-{round}"));
        let line = format!("line {round}");
        let said = Instant::now();
        wait_until("the line to arrive", || {
            runs.events.lock().unwrap().iter().any(|event| matches!(event, ServerEvent::RunEvent { event, .. } if event.text == line))
        });
        slowest = slowest.max(said.elapsed());
    }
    println!("slowest {slowest:?}");
    assert!(slowest < PROMPT, "{slowest:?}");
    bench.allow("stop-talking");
    bench.allow("say-6");
    assert_eq!(runs.done(&run.id).status, RunStatus::Succeeded);
}

#[test]
fn following_quiet_agents_costs_almost_nothing() {
    let bench = Bench::parallel(4);
    let mut host = Host::start(&bench, 4, "sleep");
    for id in host.runs.clone() {
        bench.wait_told(&id, "ready");
    }
    std::thread::sleep(Duration::from_millis(1000));
    let mut spent = || host.ask("cpu").strip_prefix("cpu ").unwrap().parse::<i64>().unwrap();
    let before = spent();
    std::thread::sleep(Duration::from_secs(2));
    let used = spent() - before;
    println!("{used} µs in 2 s for four agents");
    assert!(used < 40_000, "{used} µs of work in 2 s");
}

#[test]
fn a_flood_of_output_arrives_whole_and_in_order() {
    let bench = Bench::new();
    let runs = bench.engine();
    let started = Instant::now();
    let end = runs.whole("flood");
    println!("20000 lines in {:?}", started.elapsed());
    assert_eq!(end.status, RunStatus::Succeeded);
    let said = runs.log(&end.id).into_iter().filter(|event| event.text.starts_with("line ")).map(|event| event.text).collect::<Vec<_>>();
    assert_eq!(said.len(), 20_000);
    assert!(said.iter().enumerate().all(|(at, line)| *line == format!("line {at}")));
}

fn append(file: &Path, text: &str) {
    OpenOptions::new().append(true).open(file).unwrap().write_all(text.as_bytes()).unwrap();
}

fn saying(script: &str) -> Bench {
    let agent = json!({ "label": "Mine", "command": shell(script), "prompt": "stdin", "parser": "text" });
    Bench::with(json!({ "agents": { "mine": agent } }), json!({}))
}

#[test]
fn an_output_that_goes_on_growing_is_read_to_where_it_was_when_its_agent_was_found_gone() {
    let bench = saying("while [ ! -e ../../../log/go ]; do sleep 0.01; done; echo said");
    let first = bench.engine();
    let run = first.many(&[target("mine", None)]).remove(0);
    let (pid, file) = (first.pid(&run.id), first.run_file(&run.id, "stdout.jsonl"));
    first.close();
    bench.allow("go");
    wait_until("the agent to end", || !exists(pid));
    let more = AtomicUsize::new(0);
    let second = bench.engine_telling(move |event| {
        if matches!(event, ServerEvent::RunEvent { event, .. } if event.text == "said") && more.fetch_add(1, Ordering::SeqCst) < 200 {
            append(&file, "said\n");
        }
    });
    assert_eq!(second.done(&run.id).status, RunStatus::Succeeded);
    assert_eq!(second.log(&run.id).iter().filter(|event| event.text == "said").count(), 1);
}

#[test]
fn an_agent_is_found_gone_however_much_is_still_being_written_to_its_output() {
    const MOST: usize = 16;
    const LINES: usize = 75;
    let bench = saying(&format!("yes \"$(head -c 60000 /dev/zero | tr '\\0' x)\" | head -n {LINES}"));
    let (agent, seen, late) = (Arc::new(OnceLock::new()), AtomicUsize::new(0), Arc::new(AtomicUsize::new(0)));
    let (pid, after, folder) = (agent.clone(), late.clone(), bench.root.join(".sakuban/runs"));
    let block = format!("{}\n", "x".repeat(60_000)).repeat(LINES);
    let runs = bench.engine_telling(move |event| {
        if let ServerEvent::RunEvent { run_id, event } = event
            && event.text.starts_with("xxx")
            && seen.fetch_add(1, Ordering::SeqCst) % LINES == 0
            && after.load(Ordering::SeqCst) < MOST
        {
            let is_gone = pid.get().is_some_and(|pid| !exists(*pid));
            after.fetch_add(usize::from(is_gone), Ordering::SeqCst);
            append(&folder.join(format!("{run_id}.stdout.jsonl")), &block);
        }
    });
    let run = runs.many(&[target("mine", None)]).remove(0);
    agent.set(runs.pid(&run.id)).unwrap();
    assert_eq!(runs.done(&run.id).status, RunStatus::Succeeded);
    let late = late.load(Ordering::SeqCst);
    println!("{late} blocks read after the end");
    assert!(late < MOST / 2, "{late}");
}
