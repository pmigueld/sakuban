use sakuban_ui::store::history::{EditHistory, HISTORY_LIMIT, HistoryEntry};

use crate::support::Chance;

fn entry(seq: u64) -> HistoryEntry {
    HistoryEntry {
        seq,
        key: "01-one".into(),
        path: "01-one.md".into(),
        before: format!("before {seq}"),
        after: format!("after {seq}"),
        selected_before: None,
        selected_after: None,
    }
}

fn seqs(entries: &[HistoryEntry]) -> Vec<u64> {
    entries.iter().map(|entry| entry.seq).collect()
}

#[test]
fn a_new_edit_after_an_undo_throws_away_the_redo() {
    let mut history = EditHistory::default();
    history.record(entry(1));
    history.record(entry(2));
    let undone = history.take_undo().unwrap();
    assert_eq!(undone, entry(2));
    history.push_redo(undone.clone());
    assert_eq!(history.take_redo(), Some(undone.clone()));
    history.push_undo(undone);
    let again = history.take_undo().unwrap();
    history.push_redo(again);
    history.record(entry(3));
    assert_eq!((seqs(history.undo_entries()), seqs(history.redo_entries())), (vec![1, 3], vec![]));
    assert_eq!(history.take_redo(), None);
}

#[test]
fn an_edit_that_finished_late_takes_the_place_it_was_asked_in() {
    let mut history = EditHistory::default();
    for seq in [2, 4, 1, 3] {
        history.record(entry(seq));
    }
    assert_eq!(seqs(history.undo_entries()), [1, 2, 3, 4]);
}

#[test]
fn the_oldest_edits_are_forgotten_first() {
    let mut history = EditHistory::default();
    for seq in 1..=HISTORY_LIMIT as u64 + 7 {
        history.record(entry(seq));
    }
    assert_eq!(history.undo_entries().len(), HISTORY_LIMIT);
    assert_eq!(history.undo_entries()[0].seq, 8);
    history.push_undo(entry(200));
    assert_eq!((history.undo_entries().len(), history.undo_entries()[0].seq), (HISTORY_LIMIT, 9));
}

#[test]
fn the_two_stacks_follow_a_plain_model_through_any_sequence() {
    Chance::each(300, |chance| {
        let (mut history, mut undo, mut redo) = (EditHistory::default(), Vec::<u64>::new(), Vec::<u64>::new());
        for seq in 1..=chance.between(1, 160) as u64 {
            match chance.below(8) {
                0..=4 => {
                    history.record(entry(seq));
                    undo.push(seq);
                    redo.clear();
                }
                5 => {
                    let taken = history.take_undo();
                    assert_eq!(taken.as_ref().map(|entry| entry.seq), undo.pop());
                    if let Some(taken) = taken {
                        redo.push(taken.seq);
                        history.push_redo(taken);
                    }
                }
                6 => {
                    let taken = history.take_redo();
                    assert_eq!(taken.as_ref().map(|entry| entry.seq), redo.pop());
                    if let Some(taken) = taken {
                        undo.push(taken.seq);
                        history.push_undo(taken);
                    }
                }
                _ if chance.below(20) == 0 => {
                    history.clear();
                    (undo, redo) = (Vec::new(), Vec::new());
                }
                _ => {}
            }
            let over = undo.len().saturating_sub(HISTORY_LIMIT);
            undo.drain(..over);
            assert_eq!((seqs(history.undo_entries()), seqs(history.redo_entries())), (undo.clone(), redo.clone()));
        }
    });
}
