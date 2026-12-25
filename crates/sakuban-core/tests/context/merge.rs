use std::fmt::Write as _;

use sakuban_core::MergeChoice::{Both, Mine, Theirs};
use sakuban_core::{DiffKind, MergeChoice, MergeConflict, MergeResult, diff_slices, hash_text, merge, resolve_merge};
use serde_json::Value;

use super::golden;

fn clean(text: &str) -> MergeResult {
    MergeResult::Clean(text.to_owned())
}

fn conflict(base: &str, mine: &str, theirs: &str) -> MergeConflict {
    MergeConflict { base: base.to_owned(), mine: mine.to_owned(), theirs: theirs.to_owned(), mine_deleted: false, theirs_deleted: false }
}

fn conflicts(base: &str, mine: &str, theirs: &str) -> Vec<MergeConflict> {
    match merge(base, mine, theirs) {
        MergeResult::Conflicts(conflicts) => conflicts,
        MergeResult::Clean(text) => panic!("merged to {text:?}"),
    }
}

fn parts(before: &str, after: &str) -> String {
    let (before, after): (Vec<char>, Vec<char>) = (before.chars().collect(), after.chars().collect());
    let mut out = String::new();
    for part in diff_slices(&before, &after) {
        let sign = match part.kind {
            DiffKind::Same => '=',
            DiffKind::Added => '+',
            DiffKind::Removed => '-',
        };
        write!(out, "{sign}{}", part.count).unwrap();
    }
    out
}

#[test]
fn every_diff_of_up_to_five_letters_has_the_hunks_of_the_old_program() {
    let golden = golden::read("context-merge.json");
    let rows = golden::rows(&golden, "everyDiff");
    let words: Vec<&str> = rows.iter().map(|row| golden::text(&row[0])).collect();
    assert_eq!(words.len(), 364);
    for row in rows {
        let before = golden::text(&row[0]);
        let all: Vec<String> = words.iter().map(|after| parts(before, after)).collect();
        assert_eq!(hash_text(&all.join(";")), golden::text(&row[1]), "a diff from {before:?}");
    }
}

#[test]
fn random_diffs_have_the_hunks_of_the_old_program() {
    let golden = golden::read("context-merge.json");
    for row in golden::rows(&golden, "diffs") {
        let (before, after) = (golden::text(&row[0]), golden::text(&row[1]));
        assert_eq!(parts(before, after), golden::text(&row[2]), "{before:?} to {after:?}");
    }
}

fn flat(base: &str, mine: &str, theirs: &str) -> String {
    match merge(base, mine, theirs) {
        MergeResult::Clean(text) => format!("={text}"),
        MergeResult::Conflicts(conflicts) => {
            conflicts.iter().map(|c| format!("!{}|{}|{}|{}{}", c.base, c.mine, c.theirs, u8::from(c.mine_deleted), u8::from(c.theirs_deleted))).collect()
        }
    }
}

#[test]
fn every_merge_of_up_to_three_lines_is_the_one_of_the_old_program() {
    let golden = golden::read("context-merge.json");
    let rows = golden::rows(&golden, "everyMerge");
    let texts: Vec<&str> = rows.iter().map(|row| golden::text(&row[0])).collect();
    for row in rows {
        let base = golden::text(&row[0]);
        let all: Vec<String> = texts.iter().map(|mine| texts.iter().map(|theirs| flat(base, mine, theirs)).collect::<Vec<_>>().join("\u{1}")).collect();
        assert_eq!(hash_text(&all.join("\u{2}")), golden::text(&row[1]), "a merge from {base:?}");
    }
}

#[test]
fn random_merges_and_every_choice_come_out_as_in_the_old_program() {
    let golden = golden::read("context-merge.json");
    let mut conflicting = 0;
    for (index, row) in golden::rows(&golden, "merges").iter().enumerate() {
        let [base, mine, theirs] = [0, 1, 2].map(|at| golden::stored(&row[at]));
        let expected = &row[3];
        let what = format!("merge {index}");
        match merge(&base, &mine, &theirs) {
            MergeResult::Clean(text) => {
                assert!(expected.get("text").is_some(), "{what} should conflict");
                golden::assert_text(&text, &expected["text"], &what);
                assert_eq!(resolve_merge(&base, &mine, &theirs, &[]), text, "{what}");
            }
            MergeResult::Conflicts(found) => {
                conflicting += 1;
                let wanted = golden::rows(expected, "conflicts");
                assert_eq!(found.len(), wanted.len(), "{what}");
                for (conflict, wanted) in found.iter().zip(wanted) {
                    golden::assert_text(&conflict.base, &wanted[0], &what);
                    golden::assert_text(&conflict.mine, &wanted[1], &what);
                    golden::assert_text(&conflict.theirs, &wanted[2], &what);
                    assert_eq!(Value::from(conflict.mine_deleted), wanted[3], "{what}");
                    assert_eq!(Value::from(conflict.theirs_deleted), wanted[4], "{what}");
                }
                let turns = [Mine, Theirs, Both];
                let choices: [(&str, Vec<MergeChoice>); 4] = [
                    ("mine", vec![Mine; found.len()]),
                    ("theirs", vec![Theirs; found.len()]),
                    ("both", vec![Both; found.len()]),
                    ("turns", (0..found.len()).map(|at| turns[at % 3]).collect()),
                ];
                for (name, choices) in choices {
                    let resolved = resolve_merge(&base, &mine, &theirs, &choices);
                    golden::assert_text(&resolved, &expected[name], &format!("{what} with {name}"));
                }
            }
        }
    }
    assert!(conflicting > 300);
}

#[test]
fn conflicts_exactly_when_both_sides_change_overlapping_lines_or_insert_differently_at_one_point() {
    assert_eq!(conflicts("A\nB\nC", "A\nX\nC", "A\nY\nC"), [conflict("B", "X", "Y")]);
    assert_eq!(merge("A\nB\nC", "A\nX\nC", "A\nX\nC"), clean("A\nX\nC"));
    assert_eq!(conflicts("A\nB", "A\nX\nB", "A\nY\nB"), [conflict("", "X", "Y")]);
    assert_eq!(merge("A\nB", "A\nX\nB", "A\nX\nB"), clean("A\nX\nB"));
    assert_eq!(conflicts("A\nB\nC", "A\nX\nC", "A\nX\nY\nC"), [conflict("B", "X", "X\nY")]);
    assert_eq!(merge("A\nB\nC", "A\nX\nB\nC", "A\nB2\nC"), clean("A\nX\nB2\nC"));
    assert_eq!(merge("A\nB\nC", "A\nX\nC", "A\nB\nC\nD"), clean("A\nX\nC\nD"));
    assert_eq!(merge("A\nB\nC", "A\nC", "A\nB\nD"), clean("A\nD"));
    assert_eq!(conflicts("A\nB\nC\nD", "A\nB\nX\nC\nD", "A\nY\nD"), [conflict("B\nC", "B\nX\nC", "Y")]);
    assert_eq!(merge("A\nB\nC\nD", "A\nX\nB\nC\nD", "A\nY\nD"), clean("A\nX\nY\nD"));
    assert_eq!(merge("A\nB\nC\nD", "A\nB\nC\nX\nD", "A\nY\nD"), clean("A\nY\nX\nD"));
}

#[test]
fn tells_a_side_that_deleted_the_lines_apart_from_a_side_that_wrote_a_blank_line() {
    let deleted = MergeConflict { mine_deleted: true, ..conflict("B", "", "") };
    assert_eq!(conflicts("A\nB\nC", "A\nC", "A\n\nC"), [deleted]);
    let swapped = MergeConflict { theirs_deleted: true, ..conflict("B", "", "") };
    assert_eq!(conflicts("A\nB\nC", "A\n\nC", "A\nC"), [swapped]);
}

const BASE: &str = "A\nB\nC\nD\nE";
const MINE: &str = "A\nX\nC\nD\nM";
const THEIRS: &str = "A\nY\nC\nD\nN";

#[test]
fn gives_back_each_side_when_it_is_chosen_everywhere_and_both_when_both_is_chosen() {
    assert_eq!(conflicts(BASE, MINE, THEIRS), [conflict("B", "X", "Y"), conflict("E", "M", "N")]);
    assert_eq!(resolve_merge(BASE, MINE, THEIRS, &[Mine, Mine]), MINE);
    assert_eq!(resolve_merge(BASE, MINE, THEIRS, &[Theirs, Theirs]), THEIRS);
    assert_eq!(resolve_merge(BASE, MINE, THEIRS, &[Both, Theirs]), "A\nX\nY\nC\nD\nN");
    assert_eq!(resolve_merge(BASE, MINE, MINE, &[]), MINE);
}

#[test]
#[should_panic(expected = "Every overlapping part needs a choice.")]
fn refuses_too_few_choices() {
    resolve_merge(BASE, MINE, THEIRS, &[Mine]);
}

#[test]
#[should_panic(expected = "There are more choices than overlapping parts.")]
fn refuses_too_many_choices() {
    resolve_merge(BASE, MINE, THEIRS, &[Mine, Mine, Mine]);
}
