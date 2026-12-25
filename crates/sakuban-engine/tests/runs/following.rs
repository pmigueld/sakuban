use std::time::{Duration, Instant};

use sakuban_core::{RunStatus, ServerEvent};

use super::bench::{Bench, Host, wait_until};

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
