mod diffs;
mod incoming;
mod view;

use sakuban_ui::runs::*;
use serde_json::{Value, json};

#[test]
fn golden_diffs() {
    let data: Value = serde_json::from_str(include_str!("diffs.json")).unwrap();
    for case in data["patches"].as_array().unwrap() {
        let diff = Diff::parse(case["patch"].as_str().unwrap());
        assert_eq!(json!(diff.lines.iter().map(|l| (format!("{:?}", l.kind).to_lowercase(), &l.text)).collect::<Vec<_>>()), case["lines"]);
    }
    for case in data["words"].as_array().unwrap() {
        let changes = word_changes(case["before"].as_str().unwrap(), case["after"].as_str().unwrap());
        assert_eq!(json!(changes.iter().map(|l| (format!("{:?}", l.kind).to_lowercase(), &l.text)).collect::<Vec<_>>()), case["changes"], "{case}");
    }
}
