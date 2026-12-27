use std::cell::Cell;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use sakuban_core::MergeChoice::{Both, Mine, Theirs};
use sakuban_core::{DiffKind, DiffPart, MergeChoice, MergeConflict, MergeResult, diff_slices, hash_text, merge, resolve_merge};
use serde_json::Value;

use super::golden;
use super::random::Random;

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

fn lines(text: &str) -> Vec<&str> {
    if text.is_empty() { Vec::new() } else { text.split('\n').collect() }
}

struct Change {
    base: std::ops::Range<usize>,
    added: usize,
}

fn changes<'a>(base: &str, side: &'a str) -> (Vec<Change>, Vec<&'a str>) {
    let side = lines(side);
    let (mut found, mut written): (Vec<Change>, Vec<&str>) = (Vec::new(), Vec::new());
    let (mut at_base, mut at_side, mut joined) = (0, 0, false);
    for part in diff_slices(&lines(base), &side) {
        if part.kind == DiffKind::Same {
            at_base += part.count;
            at_side += part.count;
            joined = false;
            continue;
        }
        if !joined {
            found.push(Change { base: at_base..at_base, added: 0 });
            joined = true;
        }
        let change = found.last_mut().unwrap();
        if part.kind == DiffKind::Added {
            written.extend(&side[at_side..at_side + part.count]);
            at_side += part.count;
            change.added += part.count;
        } else {
            at_base += part.count;
            change.base.end = at_base;
        }
    }
    (found, written)
}

fn touch(a: &Change, b: &Change) -> bool {
    let (a, b) = (&a.base, &b.base);
    match (a.is_empty(), b.is_empty()) {
        (true, true) => a.start == b.start,
        (true, false) => b.start < a.start && a.start < b.end,
        (false, true) => a.start < b.start && b.start < a.end,
        (false, false) => a.start < b.end && b.start < a.end,
    }
}

fn keeps(wanted: &[&str], text: &str) -> bool {
    let mut rest = lines(text).into_iter();
    text.is_empty() || wanted.iter().all(|line| rest.any(|other| other == *line))
}

fn assert_sound(base: &str, mine: &str, theirs: &str) {
    let what = format!("{base:?} to {mine:?} and {theirs:?}");
    let result = merge(base, mine, theirs);
    if mine == base || theirs == base || mine == theirs {
        assert_eq!(result, clean(if mine == base { theirs } else { mine }), "{what}");
        return;
    }
    let ((ours, our_lines), (yours, your_lines)) = (changes(base, mine), changes(base, theirs));
    let touching = ours.iter().any(|ours| yours.iter().any(|yours| touch(ours, yours)));
    match (result, merge(base, theirs, mine)) {
        (MergeResult::Clean(text), swapped) => {
            assert_eq!(swapped, clean(&text), "{what}");
            assert!(keeps(&our_lines, &text) && keeps(&your_lines, &text), "{what}");
            if !touching && !text.is_empty() {
                let (mut wanted, mut removed) = (lines(base).len(), 0);
                for change in ours.iter().chain(&yours) {
                    wanted += change.added;
                    removed += change.base.len();
                }
                assert_eq!(lines(&text).len(), wanted - removed, "{what}");
            }
        }
        (MergeResult::Conflicts(found), MergeResult::Conflicts(swapped)) => {
            assert!(touching, "{what}");
            let swap = |c: &MergeConflict| MergeConflict {
                base: c.base.clone(),
                mine: c.theirs.clone(),
                theirs: c.mine.clone(),
                mine_deleted: c.theirs_deleted,
                theirs_deleted: c.mine_deleted,
            };
            assert_eq!(swapped.iter().map(swap).collect::<Vec<_>>(), found, "{what}");
            for conflict in &found {
                assert!((&conflict.mine, conflict.mine_deleted) != (&conflict.theirs, conflict.theirs_deleted), "{what}");
                assert!(!conflict.mine_deleted || conflict.mine.is_empty(), "{what}");
                assert!(!conflict.theirs_deleted || conflict.theirs.is_empty(), "{what}");
            }
            let everywhere = |choice| resolve_merge(base, mine, theirs, &vec![choice; found.len()]);
            assert!(keeps(&our_lines, &everywhere(Mine)), "{what}");
            assert!(keeps(&your_lines, &everywhere(Theirs)), "{what}");
            assert!(keeps(&our_lines, &everywhere(Both)) && keeps(&your_lines, &everywhere(Both)), "{what}");
        }
        (found, swapped) => panic!("{what}: {found:?} but swapped {swapped:?}"),
    }
}

#[test]
fn a_merge_keeps_what_both_sides_wrote_and_does_not_care_which_side_is_which() {
    let letters = ["A", "B", "C", ""];
    let mut texts: Vec<String> = letters.iter().map(|line| (*line).to_owned()).collect();
    for first in letters {
        texts.extend(letters.iter().map(|second| format!("{first}\n{second}")));
    }
    for base in &texts {
        for mine in &texts {
            for theirs in &texts {
                assert_sound(base, mine, theirs);
            }
        }
    }
    let mut random = Random::new(3);
    for _ in 0..4000 {
        let [base, mine, theirs] = std::array::from_fn(|_| {
            let count = random.below(9);
            (0..count).map(|_| *random.pick(&letters)).collect::<Vec<_>>().join("\n")
        });
        assert_sound(&base, &mine, &theirs);
    }
}

#[test]
fn a_long_chapter_rewritten_from_end_to_end_still_merges() {
    let chapter = |word: &str| (0..3000).map(|line| format!("{word} {line}")).collect::<Vec<_>>().join("\n");
    let (base, mine) = (chapter("base"), chapter("mine"));
    let theirs = format!("{base}\nlast");
    assert_eq!(conflicts(&base, &mine, &base.replace("base 7\n", "their 7\n")).len(), 1);
    assert_eq!(merge(&base, &base.replace("base 7\n", "my 7\n"), &theirs), clean(&theirs.replace("base 7\n", "my 7\n")));
}

fn counted(parts: &[DiffPart]) -> Vec<(DiffKind, usize)> {
    parts.iter().map(|part| (part.kind, part.count)).collect()
}

fn numbers(range: std::ops::Range<u32>) -> Vec<u32> {
    range.collect()
}

#[test]
fn a_hundred_thousand_lines_on_one_side_only_are_told_at_once() {
    let (long, replaced) = (&numbers(0..100_000)[..], &numbers(200_000..300_000)[..]);
    let limit = Duration::from_millis(100);
    let cases = [
        (&long[..0], long, vec![(DiffKind::Added, 100_000)]),
        (long, &long[..0], vec![(DiffKind::Removed, 100_000)]),
        (&long[..1], long, vec![(DiffKind::Same, 1), (DiffKind::Added, 99_999)]),
        (long, &long[..1], vec![(DiffKind::Same, 1), (DiffKind::Removed, 99_999)]),
        (&long[..1], replaced, vec![(DiffKind::Removed, 1), (DiffKind::Added, 100_000)]),
    ];
    for (old, new, expected) in cases {
        let mut quickest = Duration::MAX;
        for _ in 0..5 {
            let start = Instant::now();
            let parts = diff_slices(old, new);
            quickest = quickest.min(start.elapsed());
            assert_eq!(counted(&parts), expected);
        }
        println!("{} to {}: {quickest:?}", old.len(), new.len());
        assert!(quickest < limit, "{} to {}: {quickest:?}", old.len(), new.len());
    }
}

struct Watched<'a> {
    line: u32,
    looks: &'a Cell<usize>,
}

impl PartialEq for Watched<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.looks.set(self.looks.get() + 1);
        self.line == other.line
    }
}

#[test]
fn two_long_texts_with_nothing_in_common_are_replaced_whole_between_their_common_ends() {
    let looks = Cell::new(0);
    let text = |middle: std::ops::Range<u32>| -> Vec<Watched<'_>> {
        [numbers(0..3), numbers(middle), numbers(3..7)].concat().into_iter().map(|line| Watched { line, looks: &looks }).collect()
    };
    let parts = diff_slices(&text(100_000..112_000), &text(200_000..211_000));
    assert_eq!(counted(&parts), [(DiffKind::Same, 3), (DiffKind::Removed, 12_000), (DiffKind::Added, 11_000), (DiffKind::Same, 4)]);
    assert!(looks.get() < 40_000_000, "{} looks", looks.get());
}
