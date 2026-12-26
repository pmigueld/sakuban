use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sakuban_core::Run;
use sakuban_engine::runs::origin::{Origin, Proof};
use sakuban_engine::runs::store::RunStore;
use serde_json::{Value, json};

use super::golden::{home, stored};
use crate::files::support::{Dice, Folder, write};

const RUNS: usize = 24;

fn id_of(at: usize) -> String {
    format!("20260101-120000000-aaaa{at:02}")
}

fn record(at: usize, error: &str) -> Value {
    let maker = id_of(at - at % 3);
    let mut record = stored()[0].clone();
    record["id"] = json!(id_of(at));
    record["parentRunId"] = if at.is_multiple_of(3) { Value::Null } else { json!(id_of(at - 1)) };
    record["branch"] = json!(format!("sakuban/shelf-{maker}"));
    record["worktreePath"] = json!(home().join(&maker));
    record["baseCommit"] = json!("a".repeat(40));
    record["error"] = json!(error);
    record
}

struct Records<'a> {
    folder: &'a Path,
}

impl Records<'_> {
    fn store(&self) -> RunStore {
        RunStore::new(self.folder.join("runs"), self.folder.join("state"), home().to_path_buf())
    }

    fn record(&self, at: usize, error: &str) {
        write(&self.folder.join(format!("runs/{}.json", id_of(at))), &record(at, error).to_string());
    }

    fn marker(&self, at: usize, result: Option<&str>) {
        let run: Run = serde_json::from_value(record(at, "")).unwrap();
        let mut origin = Origin::new(&run, &id_of(at - at % 3), Proof::Marker, "/repository").unwrap();
        origin.result = result.map(|letter| letter.repeat(40));
        write(&self.folder.join(format!("state/{}.run", id_of(at))), &serde_json::to_string(&origin).unwrap());
    }

    fn change(&self, dice: &mut Dice, at: usize) {
        let (shown, marker) = (self.folder.join(format!("runs/{}.json", id_of(at))), self.folder.join(format!("state/{}.run", id_of(at))));
        match dice.below(10) {
            0 => self.record(at, "a longer reason than the one before"),
            1 => self.record(at, dice.pick(&["one", "two", "six"])),
            2 => drop(fs::remove_file(shown)),
            3 => drop(fs::remove_file(marker)),
            4 => self.marker(at, Some(dice.pick(&["b", "c"]))),
            5 => write(&marker, ""),
            6 => write(&marker, "{"),
            7 => write(&shown, "{}"),
            _ => {}
        }
    }
}

fn told(store: &RunStore) -> Vec<String> {
    let runs = store.list().into_iter().map(|run| format!("{} {:?} {:?} {:?}", run.id, run.error, run.outcome, store.origin(&run.id)));
    runs.chain([format!("{} ignored", store.ignored())]).collect()
}

fn wait_for_the_next_second() {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    thread::sleep(Duration::from_millis(1010 - u64::from(now.subsec_millis())));
}

#[test]
fn records_kept_between_readings_match_a_fresh_reading_after_any_changes() {
    let folder = Folder::new();
    let records = Records { folder: folder.path() };
    (0..RUNS).for_each(|at| {
        records.record(at, "one");
        records.marker(at, None);
    });
    let (mut kept, mut dice) = (records.store(), Dice::new(5));
    let mut most = 0;
    for round in 0..3 {
        wait_for_the_next_second();
        for step in ["settled", "just changed"] {
            kept.load(true);
            let mut fresh = records.store();
            fresh.load(false);
            for (is, was) in told(&kept).iter().zip(&told(&fresh)) {
                assert_eq!(is, was, "round {round}, {step}");
            }
            assert_eq!(told(&kept).len(), told(&fresh).len(), "round {round}, {step}");
            most = most.max(fresh.list().len());
            (0..RUNS).filter(|_| step == "settled").for_each(|at| records.change(&mut dice, at));
        }
    }
    assert_eq!(most, RUNS);
}
