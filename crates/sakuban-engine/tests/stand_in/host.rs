use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use sakuban_core::{RunScope, RunTarget};
use sakuban_engine::context::Context;
use sakuban_engine::runs::engine::{RunEngine, RunOptions};

pub fn main(args: &[String]) -> i32 {
    let [root, home, count, scenario] = args else { return 64 };
    let own = std::env::current_exe().unwrap_or_default().to_string_lossy().into_owned();
    let options = RunOptions { grace: Duration::from_millis(800), ..RunOptions::new(vec![own, "wrapper".into()]) };
    let opened = Context::open(Path::new(root), Some(Path::new(home)), Arc::new(|_| {})).and_then(|ctx| RunEngine::open(ctx, options));
    let engine = match opened {
        Ok(engine) => engine,
        Err(error) => {
            eprintln!("{error}");
            return 1;
        }
    };
    let target = RunTarget { agent_id: "fake".into(), model: Some(scenario.clone()), effort: None };
    let targets = vec![target; count.parse().unwrap_or(1)];
    if !targets.is_empty() {
        match engine.start("01-intro#goals", RunScope::Slice, &targets, None) {
            Ok(runs) => {
                for run in runs {
                    println!("run {}", run.id);
                }
            }
            Err(error) => {
                eprintln!("{error}");
                return 1;
            }
        }
    }
    println!("ready {}", engine.is_owner());
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    while std::io::stdin().read_line(&mut line).is_ok_and(|read| read > 0) {
        match line.trim() {
            order if order.starts_with("resume ") => match engine.resume(&order[7..]) {
                Ok(run) => println!("resumed {}", run.id),
                Err(error) => println!("{error}"),
            },
            order if order.starts_with("delete ") => match engine.delete_run(&order[7..]) {
                Ok(()) => println!("deleted"),
                Err(error) => println!("{}", error.to_string().replace('\n', " ")),
            },
            "cpu" => println!("cpu {}", spent()),
            "close" => {
                engine.close();
                println!("closed");
            }
            _ => {}
        }
        let _ = std::io::stdout().flush();
        line.clear();
    }
    0
}

fn spent() -> i64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    let usage = unsafe {
        libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr());
        usage.assume_init()
    };
    let seconds = |time: libc::timeval| time.tv_sec as f64 + time.tv_usec as f64 / 1e6;
    ((seconds(usage.ru_utime) + seconds(usage.ru_stime)) * 1e6) as i64
}
